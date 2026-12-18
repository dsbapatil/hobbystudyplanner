# Adaptive Study Scheduling Engine

## 1. Scheduling rules

### General rules

-   Never schedule tasks on past dates.
-   Never schedule exam-preparation tasks after the relevant exam date.
-   The day before an exam is always reserved for revision.
-   Remove the separate **Prepare for next day** task.

### Homework

-   Create one homework task after every school day.
-   Default duration: **80 minutes**.
-   Homework can be completed on the evening of the school day or on
    subsequent non-school days.
-   Homework can be moved only up to the day before the next school day.
-   For example, Friday's homework can be completed on Friday evening,
    Saturday or Sunday. It cannot be moved to Monday because Monday's
    school day creates a new homework task.
-   Never schedule homework in the past.

### Language vocabulary

-   Each vocabulary task takes **10 minutes**.
-   Schedule a maximum of one vocabulary task per day.
-   Rotate through the configured languages in order.
-   A language's vocabulary tasks can be scheduled only up to and
    including its exam date. Do not schedule further practice after that
    exam.

The rotation follows the order in which languages are configured:

  Languages configured     Daily rotation
  ------------------------ -----------------------------
  English                  EN, EN, EN, EN, ...
  English, Dutch           EN, NL, EN, NL, ...
  English, Dutch, French   EN, NL, FR, EN, NL, FR, ...

When a language is added, include it in the rotation for the schedule
being generated.

## 2. Exam preparation

### Scheduling rules

1.  **Find an empty slot first.** Prefer to schedule topics from the
    same subject together on the same day.
2.  **If no empty slot is available, consider moving existing tasks.**
    Start with tasks belonging to subjects with later exam dates.
3.  **Maintain subject grouping.** When redistributing subjects, prefer
    keeping each subject's topics together rather than spreading one
    subject across many days.
4.  **Extend study sessions only when necessary.** If no suitable task
    can be moved and no slot is available, extend a study session.
5.  **Choose extension days near the relevant exam.** Work backwards
    from the exam date.
6.  **Protect the revision day.** The day before an exam is reserved for
    revision and has a 170-minute study session.
7.  **Never exceed the maximum study-session duration of 240 minutes.**

### Subject grouping example

Suppose four Biology topics need to be scheduled across four days that
already contain Physics topics.

**Avoid:** spreading Biology across every day and leaving Physics on
every day as well.

  Day 1     Day 2     Day 3     Day 4
  --------- --------- --------- ---------
  Biology   Biology   Biology   Biology
  Physics   Physics   Physics   Physics

**Prefer:** keeping each day's study focused on one subject and
alternating subjects.

  Day 1     Day 2     Day 3     Day 4
  --------- --------- --------- ---------
  Biology   Physics   Biology   Physics

The objective is to keep topics from the same subject together and avoid
unnecessary subject switching within a study session.

## 3. Default durations

  Task or session                            Default duration
  ---------------------------------------- ------------------
  Homework                                         80 minutes
  Language vocabulary                              10 minutes
  Exam preparation --- one topic                   40 minutes
  Revision of topics                               80 minutes
  School-day study session                        130 minutes
  Weekend/holiday study session                   170 minutes
  Extended study session near exam dates          170 minutes
  Day-before-exam study session                   170 minutes
  Maximum study-session duration                  240 minutes

## 4. Scheduling behaviour for new exam-preparation tasks

### Case A: No requested date

The engine can choose a suitable date.

1.  Find an empty slot.
2.  Prefer dates that maintain subject grouping.
3.  If no empty slot is available, try moving eligible tasks.
4.  If moving tasks does not create a suitable slot, consider extending
    study sessions.
5.  Return the available scheduling option or options.

### Case B: A requested date is provided

The requested date is the preferred date. The engine considers two
groups of options.

**Option group 1 --- Keep the requested date**

-   Use an empty slot on the requested date, if available.
-   Otherwise, consider moving existing tasks.
-   If moving tasks is insufficient, consider extending the study
    session.
-   Preserve subject grouping where possible.

**Option group 2 --- Use alternative dates**

-   Find other suitable dates with empty slots.
-   If needed, consider moving existing tasks on those dates.
-   If needed, consider extending study sessions.
-   Preserve subject grouping where possible.

## 5. Intelligent scheduling API

The engine exposes two functions for intelligent scheduling: `propose()`
and `schedule()`.

### `propose()`

Analyses the requested tasks and current schedule, then returns a
confirmation, available options or a blocked result. It does not modify
the schedule.

#### Input

``` typescript
interface ProposeRequest {
  requestId: string;
  tasks: {
    taskId: string;
    date?: string;
  }[];
}
```

-   `taskId`: ID of the task to schedule.
-   `date`: Optional preferred date. If omitted, the engine can choose a
    suitable date.

#### Output

``` typescript
interface ProposalResponse {
  requestId: string;
  status: "CONFIRM" | "OPTIONS" | "BLOCKED";
  options: ProposalOption[];
}

interface ProposalOption {
  optionId: string;
  description: string;

  tasks: {
    taskId: string;
    date: string;
    extendSession?: boolean;
    remark?: string;
  }[];

  changes: {
    taskId: string;
    fromDate: string;
    toDate: string;
  }[];

  impact: {
    affectedDays: string[];
    additionalMinutes: number;
  };
}
```

-   `tasks` identifies the requested tasks and their proposed dates.
-   `changes` identifies existing tasks that need to move.
-   `extendSession` indicates whether the proposed task requires a
    longer study session.
-   `impact` summarises the affected dates and additional study time.

#### Example: Requested date has an empty slot

The student requests Biology Topic 3 on Monday. Monday has enough free
capacity, so the engine returns a confirmation.

``` json
{
  "requestId": "REQ-001",
  "status": "CONFIRM",
  "options": [
    {
      "optionId": "OPT-001",
      "description": "Schedule Biology Topic 3 on Monday",
      "tasks": [
        {
          "taskId": "BIO-03",
          "date": "2027-01-11"
        }
      ],
      "changes": [],
      "impact": {
        "affectedDays": ["2027-01-11"],
        "additionalMinutes": 0
      }
    }
  ]
}
```

#### Example: Requested date is full, but alternative dates are available

The student requests Monday. Monday has no suitable slot, but Tuesday
and Wednesday do.

The engine offers those alternative dates without moving existing tasks.

``` json
{
  "requestId": "REQ-002",
  "status": "OPTIONS",
  "options": [
    {
      "optionId": "OPT-002",
      "description": "Schedule Biology Topic 3 on Tuesday",
      "tasks": [
        {
          "taskId": "BIO-03",
          "date": "2027-01-12"
        }
      ],
      "changes": [],
      "impact": {
        "affectedDays": ["2027-01-12"],
        "additionalMinutes": 0
      }
    },
    {
      "optionId": "OPT-003",
      "description": "Schedule Biology Topic 3 on Wednesday",
      "tasks": [
        {
          "taskId": "BIO-03",
          "date": "2027-01-13"
        }
      ],
      "changes": [],
      "impact": {
        "affectedDays": ["2027-01-13"],
        "additionalMinutes": 0
      }
    }
  ]
}
```

#### Example: Requested date can be used by moving an existing task

Monday is full, but Biology can be scheduled there by moving Physics
Topic 2 to Tuesday.

``` json
{
  "requestId": "REQ-003",
  "status": "OPTIONS",
  "options": [
    {
      "optionId": "OPT-004",
      "description": "Schedule Biology on Monday and move Physics to Tuesday",
      "tasks": [
        {
          "taskId": "BIO-03",
          "date": "2027-01-11"
        }
      ],
      "changes": [
        {
          "taskId": "PHY-02",
          "fromDate": "2027-01-11",
          "toDate": "2027-01-12"
        }
      ],
      "impact": {
        "affectedDays": ["2027-01-11", "2027-01-12"],
        "additionalMinutes": 0
      }
    }
  ]
}
```

#### Example: A study session needs to be extended

No suitable task can be moved. The engine proposes extending Monday's
study session to accommodate Biology Topic 3.

``` json
{
  "requestId": "REQ-004",
  "status": "OPTIONS",
  "options": [
    {
      "optionId": "OPT-005",
      "description": "Extend Monday's study session to fit Biology Topic 3",
      "tasks": [
        {
          "taskId": "BIO-03",
          "date": "2027-01-11",
          "extendSession": true,
          "remark": "Extend the study session by 40 minutes"
        }
      ],
      "changes": [],
      "impact": {
        "affectedDays": ["2027-01-11"],
        "additionalMinutes": 40
      }
    }
  ]
}
```

### `schedule()`

Applies the option selected by the student and returns the updated
schedule.

#### Input

``` typescript
interface ScheduleRequest {
  requestId: string;
  optionId: string;
}
```

The selected option is retrieved using `requestId` and `optionId`. The
engine applies that proposal rather than generating a new scheduling
strategy.

## 6. Manual scheduling API

Students can also change their schedule directly in the UI, for example
by dragging a task to another day.

Manual operations execute the requested change directly. They do not run
the proposal process or assess alternative dates.

  Method           Responsibility
  ---------------- ---------------------------------
  `addTask()`      Add a task to a date
  `removeTask()`   Remove a task from the schedule
  `updateTask()`   Change task properties
  `moveTask()`     Move a task to another date
