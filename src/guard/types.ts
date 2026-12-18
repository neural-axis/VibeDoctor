import type { Finding } from "../core/finding";
import type { CallInfo, GuardLanguage, SourceFile } from "./source";

export type RuleMatch = {
  src: SourceFile;
  match: RegExpExecArray;
  /** Offset of the match in the file. */
  index: number;
  line: number;
  /** Set when the pattern ends at a call's opening parenthesis. */
  call?: CallInfo;
};

/** `false` drops the match; a string adds detail to the finding's message. */
export type RuleVerdict = boolean | string;

export type GuardRule = {
  /** Stable id: `<language>.<name>`. Never reuse an id for a different check. */
  id: string;
  language: GuardLanguage;
  title: string;
  message: string;
  fix: string;
  severity: Finding["severity"];
  confidence: Finding["confidence"];
  category: "security" | "privacy";
  cwe: string;
  tags?: string[];
  /** Matched against masked code: comments and string contents are blank. */
  pattern: RegExp;
  /** Whole-file precondition, checked once per file against the raw text. */
  fileRequires?: RegExp;
  check?(m: RuleMatch): RuleVerdict;
};
