import {
  Schedule,
  ScheduledSegment,
  SchedulingContext,
  SchedulingResult
} from "../domain/types";

export interface ScheduleImpact {
  movedTaskIds: string[];
  newlyScheduledTaskIds: string[];
  newlyUnscheduledTaskIds: string[];
  workloadByDate: Record<string, number>;
  changedSegmentCount: number;
}

export class ScheduleImpactAnalyzer {
  analyse(
    oldSchedule: Schedule,
    proposed: SchedulingResult
  ): ScheduleImpact {
    if (!proposed.schedule) {
      return {
        movedTaskIds: [],
        newlyScheduledTaskIds: [],
        newlyUnscheduledTaskIds: [],
        workloadByDate: {},
        changedSegmentCount: 0
      };
    }

    const oldByTask = groupSegments(oldSchedule.tasks);
    const newByTask = groupSegments(proposed.schedule.tasks);

    const movedTaskIds: string[] = [];
    const newlyScheduledTaskIds: string[] = [];
    const newlyUnscheduledTaskIds: string[] = [];

    for (const [taskId, newSegments] of newByTask) {
      const oldSegments = oldByTask.get(taskId);
      if (!oldSegments) {
        newlyScheduledTaskIds.push(taskId);
      } else if (!sameSegments(oldSegments, newSegments)) {
        movedTaskIds.push(taskId);
      }
    }

    for (const taskId of oldByTask.keys()) {
      if (!newByTask.has(taskId)) newlyUnscheduledTaskIds.push(taskId);
    }

    const workloadByDate: Record<string, number> = {};
    for (const segment of proposed.schedule.tasks) {
      workloadByDate[segment.date] =
        (workloadByDate[segment.date] ?? 0) +
        segment.endMinute - segment.startMinute;
    }

    return {
      movedTaskIds,
      newlyScheduledTaskIds,
      newlyUnscheduledTaskIds,
      workloadByDate,
      changedSegmentCount:
        movedTaskIds.length +
        newlyScheduledTaskIds.length +
        newlyUnscheduledTaskIds.length
    };
  }
}

function groupSegments(segments: ScheduledSegment[]): Map<string, ScheduledSegment[]> {
  const map = new Map<string, ScheduledSegment[]>();
  for (const segment of segments) {
    map.set(segment.taskId, [...(map.get(segment.taskId) ?? []), segment]);
  }
  for (const values of map.values()) {
    values.sort((a, b) =>
      a.date.localeCompare(b.date) || a.startMinute - b.startMinute
    );
  }
  return map;
}

function sameSegments(a: ScheduledSegment[], b: ScheduledSegment[]): boolean {
  if (a.length !== b.length) return false;
  return a.every((x, i) =>
    x.date === b[i].date &&
    x.startMinute === b[i].startMinute &&
    x.endMinute === b[i].endMinute &&
    x.slotId === b[i].slotId
  );
}
