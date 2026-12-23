import type { Types } from "mongoose";

export type ConfidenceLevel = "new" | "learning" | "known";

export type CefrLevel = "A1" | "A2" | "B1" | "B2" | "C1" | "C2";

export interface IVocabExample {
	sentence: string;
	translation?: string;
}

/**
 * Language-learning details for entries that are English vocabulary (e.g.
 * imported from Kindle). Optional — plain glossary terms don't have it.
 */
export interface IVocabDetails {
	lemma?: string;
	partOfSpeech?: string;
	/** IPA, e.g. "/rɪˈlʌktənt/" */
	pronunciation?: string;
	/** Indonesian translation */
	translation?: string;
	/** The definition in Indonesian */
	definitionTranslation?: string;
	examples?: IVocabExample[];
	synonyms?: string[];
	antonyms?: string[];
	cefr?: CefrLevel;
	usageNote?: string;
	collocations?: string[];
	/** Sentence the word was found in while reading */
	context?: string;
}

export interface IGlossaryEntry {
	term: string;
	definition: string;
	category?: string;
	color?: string;
	sourceNote?: string;
	confidence: ConfidenceLevel;
	vocab?: IVocabDetails;
	createdBy: Types.ObjectId;
}
