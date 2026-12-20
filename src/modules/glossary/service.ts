import { TypeCompiler } from "@sinclair/typebox/compiler";
import { fail, ok } from "../../libs/response";
import type {
	GlossaryBulkCreate,
	GlossaryCreate,
	GlossaryExists,
	GlossaryQuery,
	GlossaryUpdate,
} from "./model";
import { GlossaryEntry, glossaryCreate } from "./model";

const createValidator = TypeCompiler.Compile(glossaryCreate);

/** Case-insensitive compare — matches how terms are deduplicated. */
const TERM_COLLATION = { locale: "en", strength: 2 } as const;

/** Key for case/whitespace-insensitive term comparison. */
export function termKey(term: string): string {
	return term.trim().replace(/\s+/g, " ").toLocaleLowerCase("en");
}

function toDoc(userId: string, data: GlossaryCreate) {
	return {
		term: data.term.trim(),
		definition: data.definition,
		color: data.color ?? undefined,
		category: data.category ?? undefined,
		sourceNote: data.sourceNote ?? undefined,
		confidence: data.confidence ?? "new",
		vocab: data.vocab ?? undefined,
		createdBy: userId,
	};
}

/** Existing entries of this user whose term matches any of `terms`, keyed by termKey. */
async function findExistingByKey(userId: string, terms: string[]) {
	const unique = [...new Set(terms.map((t) => t.trim()).filter(Boolean))];
	const found = new Map<string, { _id: unknown; term: string }>();
	if (unique.length === 0) return found;
	const docs = await GlossaryEntry.find(
		{ createdBy: userId, term: { $in: unique } },
		{ term: 1 },
	)
		.collation(TERM_COLLATION)
		.lean();
	for (const doc of docs) {
		const key = termKey(doc.term);
		if (!found.has(key)) found.set(key, { _id: doc._id, term: doc.term });
	}
	return found;
}

type BulkSkipped = {
	index: number;
	term: string;
	reason: "duplicate-existing" | "duplicate-in-batch";
	existingId?: unknown;
};
type BulkFailed = { index: number; term: string | null; errors: string[] };
type BulkCreated = { index: number; term: string; _id: unknown };

export abstract class GlossaryService {
	static async create(userId: string, data: GlossaryCreate) {
		const entry = await GlossaryEntry.create(toDoc(userId, data));
		return ok(entry, "Glossary entry created");
	}

	/** Which of `terms` already exist for this user (case-insensitive). */
	static async findExisting(userId: string, { terms }: GlossaryExists) {
		const found = await findExistingByKey(userId, terms);
		return ok(
			{ existing: [...found.values()] },
			`${found.size} existing term(s) found`,
		);
	}

	/**
	 * Bulk import with partial success: every entry is validated on its own,
	 * duplicates (against the collection and within the batch) are skipped, and
	 * only the rest is inserted. The response reports each entry by its index
	 * in the request so the client can retry just the failed ones.
	 */
	static async bulkCreate(userId: string, { entries }: GlossaryBulkCreate) {
		const created: BulkCreated[] = [];
		const skipped: BulkSkipped[] = [];
		const failed: BulkFailed[] = [];

		const valid: { index: number; data: GlossaryCreate }[] = [];
		entries.forEach((raw, index) => {
			if (createValidator.Check(raw)) {
				// Narrow explicitly: elysia's `t` and the standalone compiler can
				// resolve to different TypeBox copies, which breaks the type guard.
				const data = raw as GlossaryCreate;
				if (data.term.trim() && data.definition.trim()) {
					valid.push({ index, data });
					return;
				}
			}
			const term =
				raw && typeof raw === "object" && "term" in raw
					? String((raw as { term: unknown }).term)
					: null;
			const errors = [...createValidator.Errors(raw)].map(
				(e) => `${e.path || "/"}: ${e.message}`,
			);
			failed.push({
				index,
				term,
				errors: errors.length ? errors : ["term and definition are required"],
			});
		});

		const existing = await findExistingByKey(
			userId,
			valid.map((v) => v.data.term),
		);

		const seen = new Set<string>();
		const toInsert: { index: number; key: string; data: GlossaryCreate }[] = [];
		for (const v of valid) {
			const key = termKey(v.data.term);
			const match = existing.get(key);
			if (match) {
				skipped.push({
					index: v.index,
					term: v.data.term,
					reason: "duplicate-existing",
					existingId: match._id,
				});
			} else if (seen.has(key)) {
				skipped.push({
					index: v.index,
					term: v.data.term,
					reason: "duplicate-in-batch",
				});
			} else {
				seen.add(key);
				toInsert.push({ index: v.index, key, data: v.data });
			}
		}

		if (toInsert.length > 0) {
			const startedAt = new Date(Date.now() - 1000);
			try {
				const docs = await GlossaryEntry.insertMany(
					toInsert.map((v) => toDoc(userId, v.data)),
					{ ordered: false },
				);
				docs.forEach((doc, i) => {
					created.push({
						index: toInsert[i].index,
						term: doc.term,
						_id: doc._id,
					});
				});
			} catch (err) {
				// Some inserts may have gone through. Rather than rely on the shape of
				// the driver's bulk error, look up what was actually written.
				const written = await GlossaryEntry.find(
					{
						createdBy: userId,
						term: { $in: toInsert.map((v) => v.data.term.trim()) },
						createdAt: { $gte: startedAt },
					},
					{ term: 1 },
				)
					.collation(TERM_COLLATION)
					.lean();
				const writtenByKey = new Map(
					written.map((doc) => [termKey(doc.term), doc]),
				);
				const message =
					err instanceof Error ? err.message : "Could not save entry";
				for (const v of toInsert) {
					const doc = writtenByKey.get(v.key);
					if (doc) {
						created.push({ index: v.index, term: doc.term, _id: doc._id });
					} else {
						failed.push({
							index: v.index,
							term: v.data.term,
							errors: [message],
						});
					}
				}
			}
		}

		const byIndex = (a: { index: number }, b: { index: number }) =>
			a.index - b.index;
		created.sort(byIndex);
		skipped.sort(byIndex);
		failed.sort(byIndex);

		const summary = {
			submitted: entries.length,
			created: created.length,
			skipped: skipped.length,
			failed: failed.length,
		};
		return ok(
			{ summary, created, skipped, failed },
			`${summary.created} of ${summary.submitted} entries created`,
		);
	}

	static async findAll(userId: string, query: GlossaryQuery) {
		const page = query.page ?? 1;
		const limit = query.limit ?? 50;
		const filter: Record<string, unknown> = { createdBy: userId };

		if (query.category !== undefined) {
			filter.category = query.category;
		}

		if (query.confidence !== undefined) {
			filter.confidence = query.confidence;
		}

		const sort: Record<string, 1 | -1> = {};
		switch (query.sort) {
			case "az":
				sort.term = 1;
				break;
			case "newest":
				sort.createdAt = -1;
				break;
			case "oldest":
				sort.createdAt = 1;
				break;
			default:
				sort.createdAt = -1;
		}

		// Search narrows the same owner/category/confidence filter, so results
		// never leak other users' entries and `total` counts the matches.
		if (query.search) {
			filter.$text = { $search: query.search };
		}

		const queryBuilder = query.search
			? GlossaryEntry.find(filter, {
					score: { $meta: "textScore" } as const,
				}).sort({ score: { $meta: "textScore" }, ...sort })
			: GlossaryEntry.find(filter).sort(sort);

		const [entries, total] = await Promise.all([
			queryBuilder
				.skip((page - 1) * limit)
				.limit(limit)
				.lean(),
			GlossaryEntry.countDocuments(filter),
		]);

		return ok({ entries, total, page, limit }, "Glossary entries fetched");
	}

	static async findById(id: string, userId: string) {
		const entry = await GlossaryEntry.findOne({
			_id: id,
			createdBy: userId,
		}).lean();
		if (!entry) return fail(404, "Glossary entry not found");
		return ok(entry, "Glossary entry fetched");
	}

	static async update(id: string, userId: string, data: GlossaryUpdate) {
		const entry = await GlossaryEntry.findOne({ _id: id, createdBy: userId });
		if (!entry) return fail(404, "Glossary entry not found");

		const { color, ...rest } = data;
		Object.assign(entry, rest);
		// null means "remove the color" — unset the field instead of storing null
		if (color !== undefined) entry.color = color ?? undefined;
		await entry.save();
		return ok(entry, "Glossary entry updated");
	}

	static async remove(id: string, userId: string) {
		const entry = await GlossaryEntry.findOneAndDelete({
			_id: id,
			createdBy: userId,
		}).lean();
		if (!entry) return fail(404, "Glossary entry not found");
		return ok(entry, "Glossary entry deleted");
	}
}
