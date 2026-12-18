export type TaskType = "learning" | "practice" | "revision" | "mock_exam";
export type TaskStatus = "pending" | "completed" | "partially_completed";

export interface StudyTask {
  id: string;
  subjectId: string;
  title: string;
  type: TaskType;
  durationMinutes: number;
  remainingMinutes?: number;
  deadline?: string; // YYYY-MM-DD
  priority: number; // 1..10
  difficulty: number; // 1..5
  sequence?: number;
  dependencies?: string[];
  splittable: boolean;
  status: TaskStatus;
}

export interface Exam {
  id: string;
  subjectId: string;
  date: string; // YYYY-MM-DD
  revisionMinutes: number;
  mockExamMinutes?: number;
}

export interface StudySlot {
  id: string;
  date: string; // YYYY-MM-DD
  startMinute: number; // minutes after midnight
  endMinute: number;
  maxSubjectCount?: number;
}

export interface SubjectProfile {
  subjectId: string;
  difficulty: number; // 1..5
  confidence: number; // 1..5
  avoidanceTendency: number; // 0..1, based on observed behaviour
}

export interface StudentPreferences {
  avoidSubjectSwitching: boolean;
  preferTopicContinuity: boolean;
  preferredSessionMinutes: number;
  maximumDailyStudyMinutes: number;
  avoidSubjectsOnDates?: Record<string, string[]>;
}

export interface SchedulingContext {
  tasks: StudyTask[];
  exams: Exam[];
  slots: StudySlot[];
  subjectProfiles: SubjectProfile[];
  preferences: StudentPreferences;
}

export interface ScheduledSegment {
  taskId: string;
  subjectId: string;
  slotId: string;
  date: string;
  startMinute: number;
  endMinute: number;
}

export interface Schedule {
  id: string;
  tasks: ScheduledSegment[];
  unscheduledTasks: Array<{ taskId: string; remainingMinutes: number }>;
  generatedAt: string;
}

export interface SchedulingResult {
  status: "optimal" | "feasible" | "infeasible" | "unknown";
  schedule?: Schedule;
  warnings: string[];
  academicRisks: string[];
  solverStatus?: string;
  objectiveValue?: number;
}

export interface ReschedulingChange {
  type: "unavailable" | "avoid_subject" | "missed_task" | "new_commitment" | "preference_change";
  date?: string;
  subjectId?: string;
  taskId?: string;
  description?: string;
}

export interface SolverRequest {
  context: SchedulingContext;
  previousSchedule?: Schedule;
  changes?: ReschedulingChange[];
  today: string;
  timeLimitSeconds?: number;
}
