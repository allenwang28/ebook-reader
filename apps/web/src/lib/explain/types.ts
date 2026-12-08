// Shapes shared by the Explain client, its log records and its view.
export interface OutlineLine {
  depth: number;
  text: string;
  gloss: string;
}
export interface GrammarPoint {
  chunk: string;
  grammar_id: string;
  name: string;
  explain: string;
}
export interface Explanation {
  outline: OutlineLine[];
  grammar: GrammarPoint[];
  translation: string;
}
export interface ExplainReply extends Explanation {
  model: string;
}
export interface StoredExplanation extends ExplainReply {
  book: string;
  sentence: string;
}
export interface QaTurn {
  q: string;
  a: string;
}
