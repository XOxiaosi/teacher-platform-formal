ALTER TABLE "TeacherWorkspacePreference" ADD COLUMN "teachingPreferences" JSONB;
ALTER TABLE "TeacherWorkspacePreference" ADD COLUMN "teachingRevision" INTEGER NOT NULL DEFAULT 0;
