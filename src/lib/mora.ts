// Counts mora (the rhythmic units of Japanese verse) in a kana reading, so the tanka generator can check the model's
// output against the 5-7-5-7-7 pattern itself rather than trusting the model's own claim.

/** Target mora count for each of a tanka's five lines. */
export const TANKA_PATTERN = [5, 7, 5, 7, 7] as const;

// Small kana combine with the preceding kana into a single mora (きょ, ファ, ティ), so they don't count on their own.
// Small っ/ッ is the exception: it's a full mora (a held consonant), so it isn't listed here.
const COMBINING_SMALL_KANA = new Set('ぁぃぅぇぉゃゅょゎァィゥェォャュョヮ');

// Hiragana ぁ–ゖ plus the iteration marks ゝゞ, katakana ァ–ヺ plus ヽヾ, and the long-vowel mark ー.
const KANA = /^[ぁ-ゖゝゞァ-ヺーヽヾ]$/;

// Spaces and punctuation are allowed in a reading but carry no mora.
const IGNORABLE = /^[\s\p{P}・]$/u;

const isKana = (char: string): boolean => KANA.test(char);

/**
 * Number of mora in a kana string. Each kana is one mora, including っ, ん and ー, except small ゃゅょぁぃぅぇぉゎ
 * (and their katakana forms), which merge with the kana before them. Anything that isn't kana is ignored: use
 * `nonKanaCharacters` to tell whether the count can be trusted.
 */
export function countMora(reading: string): number {
	let mora = 0;
	for (const char of reading) {
		if (isKana(char) && !COMBINING_SMALL_KANA.has(char)) mora++;
	}
	return mora;
}

/**
 * Characters in a reading that are neither kana nor spaces/punctuation, such as kanji or Latin letters a model left in
 * the reading. If there are any, `countMora` will undercount.
 */
export function nonKanaCharacters(reading: string): string[] {
	return [...reading].filter((char) => !isKana(char) && !IGNORABLE.test(char));
}
