// Shared view data for saved feedback and its history; no HTTP client dependency.
export interface SavedFeedback {
  id: string;
  teacherId: string;
  studentId: string;
  lessonId: string | null;
  title: string;
  content: string;
  status: 'draft' | 'reviewed' | 'sent' | 'archived';
  channel: string | null;
  parentName: string | null;
  sentAt: string | null;
  moderationFlagged: boolean | null;
  moderationReasons: string[] | null;
  createdAt: string;
  updatedAt: string;
}

export type FeedbackHistorySnapshot = { title: string | null; content: string | null; status: string | null; sentAt: string | null };
export type FeedbackHistory = { current: SavedFeedback; total: number; items: { id: string; timestamp: string; action: string; before: FeedbackHistorySnapshot | null; after: FeedbackHistorySnapshot | null }[] };
