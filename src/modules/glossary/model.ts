import { t } from "elysia";
import mongoose, { Schema } from "mongoose";
import type {
	CefrLevel,
	ConfidenceLevel,
	IGlossaryEntry,
	IVocabDetails,
} from "./types";

const confidenceEnum = t.Union([
	t.Literal("new"),
	t.Literal("learning"),
	t.Literal("known"),
]);

const CEFR_LEVELS = ["A1", "A2", "B1", "B2", "C1", "C2"] satisfies CefrLevel[];

const cefrEnum = t.Union(CEFR_LEVELS.map((level) => t.Literal(level)));

const shortList = t.Array(t.String({ maxLength: 120 }), { maxItems: 10 });

// Language-learning details (Bulk Add Vocabulary). Every field is optional so
// the AI can leave out what it can't produce reliably.
export const vocabDetails = t.Object({
	lemma: t.Optional(t.String({ maxLength: 120 })),
	partOfSpeech: t.Optional(t.String({ maxLength: 40 })),
	pronunciation: t.Optional(t.String({ maxLength: 120 })),
	translation: t.Optional(t.String({ maxLength: 300 })),
	/** The definition in Indonesian */
	definitionTranslation: t.Optional(t.String({ maxLength: 1000 })),
	examples: t.Optional(
		t.Array(
			t.Object({
				sentence: t.String({ minLength: 1, maxLength: 500 }),
				translation: t.Optional(t.String({ maxLength: 500 })),
			}),
			{ maxItems: 5 },
		),
	),
	synonyms: t.Optional(shortList),
	antonyms: t.Optional(shortList),
	cefr: t.Optional(cefrEnum),
	usageNote: t.Optional(t.String({ maxLength: 1000 })),
	collocations: t.Optional(shortList),
	context: t.Optional(t.String({ maxLength: 1000 })),
});

export const glossaryCreate = t.Object({
	term: t.String({ minLength: 1, maxLength: 255 }),
	definition: t.String({ minLength: 1 }),
	// null = no color (the form sends null when nothing is picked)
	color: t.Optional(t.Nullable(t.String({ pattern: "^#[0-9a-fA-F]{6}$" }))),
	category: t.Optional(t.String({ maxLength: 100 })),
	sourceNote: t.Optional(t.String({ maxLength: 1000 })),
	confidence: t.Optional(confidenceEnum),
	vocab: t.Optional(vocabDetails),
});

export const MAX_BULK_ENTRIES = 200;

// Entries are validated one by one in the service (not here) so a single bad
// entry is reported as failed instead of rejecting the whole import.
export const glossaryBulkCreate = t.Object({
	entries: t.Array(t.Unknown(), { minItems: 1, maxItems: MAX_BULK_ENTRIES }),
});

export const glossaryExists = t.Object({
	terms: t.Array(t.String({ maxLength: 255 }), { maxItems: 1000 }),
});

export const glossaryUpdate = t.Partial(
	t.Object({
		term: t.String({ minLength: 1, maxLength: 255 }),
		definition: t.String({ minLength: 1 }),
		// null clears the color
		color: t.Nullable(t.String({ pattern: "^#[0-9a-fA-F]{6}$" })),
		category: t.String({ maxLength: 100 }),
		sourceNote: t.String({ maxLength: 1000 }),
		confidence: confidenceEnum,
		vocab: vocabDetails,
	}),
);

export const glossaryQuery = t.Object({
	search: t.Optional(t.String()),
	/** Part of the term or of its Indonesian translation ("luct" → reluctant). */
	contains: t.Optional(t.String({ minLength: 1, maxLength: 255 })),
	/** The whole term, ignoring case. */
	term: t.Optional(t.String({ minLength: 1, maxLength: 255 })),
	/** First letter of the term, accents folded; "#" = not a letter A–Z. */
	letter: t.Optional(t.String({ pattern: "^[A-Z#]$" })),
	/** Book the words come from (`sourceNote`), ignoring case and extra spaces. */
	book: t.Optional(t.String({ minLength: 1, maxLength: 1000 })),
	category: t.Optional(t.String({ maxLength: 100 })),
	confidence: t.Optional(confidenceEnum),
	sort: t.Optional(
		t.Union([t.Literal("az"), t.Literal("newest"), t.Literal("oldest")]),
	),
	page: t.Optional(t.Numeric({ minimum: 1 })),
	limit: t.Optional(t.Numeric({ minimum: 1, maximum: 200 })),
});

export type GlossaryCreate = typeof glossaryCreate.static;
export type GlossaryUpdate = typeof glossaryUpdate.static;
export type GlossaryQuery = typeof glossaryQuery.static;
export type GlossaryBulkCreate = typeof glossaryBulkCreate.static;
export type GlossaryExists = typeof glossaryExists.static;

// ─── Mongoose model ───────────────────────────────────────────

/** Case-insensitive compare — how terms are deduplicated and sorted A–Z. */
export const TERM_COLLATION = { locale: "en", strength: 2 } as const;

const VocabDetailsSchema = new Schema<IVocabDetails>(
	{
		lemma: { type: String, trim: true, maxlength: 120 },
		partOfSpeech: { type: String, trim: true, maxlength: 40 },
		pronunciation: { type: String, trim: true, maxlength: 120 },
		translation: { type: String, trim: true, maxlength: 300 },
		definitionTranslation: { type: String, trim: true, maxlength: 1000 },
		examples: {
			type: [
				{
					_id: false,
					sentence: { type: String, required: true, maxlength: 500 },
					translation: { type: String, maxlength: 500 },
				},
			],
			default: undefined,
		},
		synonyms: { type: [String], default: undefined },
		antonyms: { type: [String], default: undefined },
		cefr: { type: String, enum: CEFR_LEVELS },
		usageNote: { type: String, maxlength: 1000 },
		collocations: { type: [String], default: undefined },
		context: { type: String, maxlength: 1000 },
	},
	{ _id: false },
);

const GlossaryEntrySchema = new Schema<IGlossaryEntry>(
	{
		term: { type: String, required: true, trim: true, maxlength: 255 },
		definition: { type: String, required: true },
		category: { type: String, maxlength: 100 },
		sourceNote: { type: String, maxlength: 1000 },
		color: { type: String, match: /^#[0-9a-fA-F]{6}$/ },
		confidence: {
			type: String,
			enum: ["new", "learning", "known"] satisfies ConfidenceLevel[],
			default: "new",
		},
		vocab: { type: VocabDetailsSchema, default: undefined },
		createdBy: { type: Schema.Types.ObjectId, ref: "User", required: true },
	},
	{ timestamps: true },
);

GlossaryEntrySchema.index({ createdBy: 1, confidence: 1 });
GlossaryEntrySchema.index({ createdBy: 1, category: 1 });
GlossaryEntrySchema.index({ createdBy: 1, color: 1 });
// A–Z pages. Only used by queries that ask for the same collation.
GlossaryEntrySchema.index(
	{ createdBy: 1, term: 1, _id: 1 },
	{ collation: TERM_COLLATION },
);
GlossaryEntrySchema.index({ term: "text", definition: "text" });

export const GlossaryEntry = mongoose.model<IGlossaryEntry>(
	"GlossaryEntry",
	GlossaryEntrySchema,
);
