import { oneLine, truncate } from "../lib/text.ts";
import type { Decider, Question } from "./client.ts";

export interface Note {
  name: string;
  about: string;
}

export const noteFits = 0.5;
const maxNotes = 200;

export const scoreNotes = async (decider: Decider, message: string, notes: Note[], before = ""): Promise<{ note: Note; score: number }[] | null> => {
  if (!notes.length || notes.length > maxNotes) return notes.length ? null : [];
  const questions = Object.fromEntries(notes.map((note, index): [string, Question] => [`note_${index}`, {
    type: "noul",
    instructions: `There is a saved note called "${oneLine(note.name, 80)}" about: ${oneLine(note.about, 300)}. Is the newest message about the same thing, so that the note would help with it?`,
    criteria: {
      true_description: "The newest message is about this subject, by name or because it carries on the earlier message about it.",
      false_description: "The newest message is about something else, or is too general to belong to any subject.",
    },
  }]));
  const decision = await decider.ask(JSON.stringify({ earlier_message: truncate(before, 800), newest_message: truncate(message, 4_000) }), questions);
  return decision && notes.map((note, index) => ({ note, score: decision.answers[`note_${index}`]!.noul! }));
};

export const fittingNotes = async (decider: Decider, message: string, notes: Note[], before = ""): Promise<Note[] | null> => {
  const scores = await scoreNotes(decider, message, notes, before);
  return scores && scores.filter(({ score }) => score >= noteFits).sort((a, b) => b.score - a.score).map(({ note }) => note);
};
