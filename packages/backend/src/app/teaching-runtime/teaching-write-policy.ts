/** Server-owned policy. Tool names stay stable for persisted task checkpoints. */
export const AUTO_SAVE_ACTIONS: Readonly<Record<string, string>> = Object.freeze({
  'students.updateProfile.prepare': 'students.updateProfile',
  'students.updateStatus.prepare': 'students.updateStatus',
  'lessons.updateRecord.prepare': 'lessons.updateRecord',
  'students.records.capture.prepare': 'students.records.capture',
  'communications.create.prepare': 'communications.create',
  'memos.prepare': 'memos.create',
  'memos.update.prepare': 'memos.update',
  'memos.updateStatus.prepare': 'memos.updateStatus',
  'feedback.draft.create.prepare': 'feedback.draft.create',
  'feedback.updateContent.prepare': 'feedback.updateContent',
  'feedback.updateStatus.prepare': 'feedback.updateStatus',
  'teacher.preferences.update.prepare': 'teacher.preferences.update',
  'materials.candidates.edit.prepare': 'materials.candidate.update',
  'materials.candidates.defer.prepare': 'materials.candidate.update',
  'materials.candidates.reject.prepare': 'materials.candidate.update',
  'materials.candidates.archive.prepare': 'materials.candidate.update',
});

export function autoSaveTools(writes: readonly string[]): readonly string[] {
  // A mixed request is reviewed as a whole; never save its easy parts first.
  return writes.length && writes.every(name => Object.hasOwn(AUTO_SAVE_ACTIONS, name)) ? writes : [];
}

export function isMixedWriteRequest(writes: readonly string[]): boolean {
  return writes.some(name => Object.hasOwn(AUTO_SAVE_ACTIONS, name)) && writes.some(name => !Object.hasOwn(AUTO_SAVE_ACTIONS, name));
}
