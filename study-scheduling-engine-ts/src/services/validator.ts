import {
  Schedule,
  SchedulingContext,
  ScheduledSegment
} from "../domain/types";

export interface ValidationResult {
  valid: boolean;
  errors: string[];
}

export class ScheduleValidator {
  validate(context: SchedulingContext, schedule: Schedule): ValidationResult {
    const errors: string[] = [];
    const tasks = new Map(context.tasks.map(task => [task.id, task]));
    const slots = new Map(context.slots.map(slot => [slot.id, slot]));

    for (const segment of schedule.tasks) {
      const task = tasks.get(segment.taskId);
      const slot = slots.get(segment.slotId);

      if (!task || !slot) {
        errors.push(`Unknown task or slot: ${segment.taskId}/${segment.slotId}`);
        continue;
      }

      if (
        segment.date !== slot.date ||
        segment.startMinute < slot.startMinute ||
        segment.endMinute > slot.endMinute ||
        segment.endMinute <= segment.startMinute
      ) {
        errors.push(`Segment outside its availability slot: ${segment.taskId}`);
      }

      if (task.deadline && segment.date > task.deadline) {
        errors.push(`Task scheduled after deadline: ${task.id}`);
      }

      if (task.status === "completed") {
        errors.push(`Completed task was scheduled again: ${task.id}`);
      }
    }

    const byDate = groupBy(schedule.tasks, x => x.date);
    for (const [date, segments] of byDate) {
      const sorted = [...segments].sort((a, b) => a.startMinute - b.startMinute);
      for (let i = 1; i < sorted.length; i++) {
        if (sorted[i].startMinute < sorted[i - 1].endMinute) {
          errors.push(`Overlapping study segments on ${date}`);
          break;
        }
      }

      const dailyMinutes = segments.reduce(
        (sum, segment) => sum + segment.endMinute - segment.startMinute,
        0
      );
      if (dailyMinutes > context.preferences.maximumDailyStudyMinutes) {
        errors.push(`Daily study limit exceeded on ${date}`);
      }
    }

    // Validate task dependencies using the final completion time of each task.
    const completion = new Map<string, number>();
    for (const segment of schedule.tasks) {
      const end = dayMinute(segment.date, segment.endMinute);
      completion.set(segment.taskId, Math.max(completion.get(segment.taskId) ?? -1, end));
    }

    for (const task of context.tasks) {
      if (task.status === "completed") continue;
      const taskSegments = schedule.tasks.filter(x => x.taskId === task.id);
      if (!taskSegments.length) continue;

      const firstStart = Math.min(
        ...taskSegments.map(x => dayMinute(x.date, x.startMinute))
      );

      for (const dependencyId of task.dependencies ?? []) {
        const dependency = tasks.get(dependencyId);
        if (!dependency) {
          errors.push(`Missing dependency ${dependencyId} for ${task.id}`);
          continue;
        }
        if (dependency.status === "completed") continue;

        const dependencyEnd = completion.get(dependencyId);
        if (dependencyEnd === undefined || dependencyEnd > firstStart) {
          errors.push(`Dependency order violated: ${dependencyId} before ${task.id}`);
        }
      }
    }

    // Ensure non-splittable tasks are allocated in one continuous segment.
    for (const task of context.tasks.filter(x => !x.splittable)) {
      const segments = schedule.tasks.filter(x => x.taskId === task.id);
      if (segments.length > 1) {
        errors.push(`Non-splittable task split across segments: ${task.id}`);
      }
    }

    return { valid: errors.length === 0, errors };
  }
}

function groupBy<T>(items: T[], keyFn: (item: T) => string): Map<string, T[]> {
  const result = new Map<string, T[]>();
  for (const item of items) {
    const key = keyFn(item);
    result.set(key, [...(result.get(key) ?? []), item]);
  }
  return result;
}

function dayMinute(date: string, minute: number): number {
  return Math.floor(Date.parse(`${date}T00:00:00Z`) / 60_000) + minute;
}
