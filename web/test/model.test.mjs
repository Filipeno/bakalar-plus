import assert from "node:assert/strict";
import { addDays, addSchoolDays, byPeriod, dayFor, dowOf, hhmm, isoDate, lessonGroups, mondayOf, pad, parseIso, targetKey, toMin, usualRoom, today, liveLessons, groupFamilies, mergeWeeks, filterGroups } from "../src/lib/model.ts";

const lesson = (o) => ({ hour: "1", begin: "08:00", end: "08:45", subject: "MAT", subjectName: "Matematika", teacher: "AB", teacherName: "", room: "101", roomName: "", group: "", ...o });

// dates (2026-11-10 is a Tuesday)
assert.equal(pad(7), "07");
assert.equal(isoDate(parseIso("2026-11-10")), "2026-11-10");
assert.equal(addDays("2026-11-30", 1), "2026-12-01");
assert.equal(addDays("2026-03-01", -1), "2026-02-28");
assert.equal(mondayOf("2026-11-10"), "2026-11-09");
assert.equal(mondayOf("2026-11-15"), "2026-11-09", "Sunday belongs to the week that started on Monday");
assert.equal(mondayOf("2026-11-09"), "2026-11-09");
assert.equal(dowOf("2026-11-09"), 1);
assert.equal(dowOf("2026-11-15"), 7);
assert.equal(addSchoolDays("2026-11-13", 1), "2026-11-16", "Friday + 1 school day = Monday");
assert.equal(addSchoolDays("2026-11-10", 3), "2026-11-13");

// times
assert.equal(toMin("08:30"), 510);
assert.equal(toMin("9"), 540);
assert.equal(hhmm("08:05"), "8:05");
assert.equal(targetKey({ kind: "class", id: "X1" }), "class:X1");

// groups
assert.deepEqual(lessonGroups({ group: "AJ_1, NJ_2 · lichý týden" }), ["AJ_1", "NJ_2"]);
assert.deepEqual(lessonGroups({ group: "AJ_1<br/>AJ_2" }), ["AJ_1", "AJ_2"]);
assert.deepEqual(lessonGroups({ group: "" }), []);

// byPeriod merges parallel groups and sorts by start time
const day = { date: "2026-11-10", dow: 2, lessons: [
  lesson({ begin: "09:00", end: "09:45", group: "AJ_1" }),
  lesson({ begin: "08:00", end: "08:45", group: "AJ_1" }),
  lesson({ begin: "08:00", end: "08:45", group: "NJ_1", subject: "NJ" }),
] };
const p = byPeriod(day);
assert.equal(p.length, 2);
assert.equal(p[0].begin, "08:00");
assert.equal(p[0].lessons.length, 2);

// dayFor: by date; the permanent timetable matches by weekday
const wk = { term: "actual", days: [day] };
assert.equal(dayFor(wk, "2026-11-10"), day);
assert.equal(dayFor(wk, "2026-11-17"), undefined);
assert.equal(dayFor({ term: "permanent", days: [{ ...day, date: null }] }, "2026-11-17").dow, 2);
assert.equal(dayFor(undefined, "2026-11-10"), undefined);

// usualRoom ignores removed lessons and picks the most frequent room
const rw = { term: "actual", days: [{ ...day, lessons: [lesson({ room: "A" }), lesson({ room: "B" }), lesson({ room: "B" }), lesson({ room: "A", removed: true }), lesson({ room: "A", removed: true })] }] };
assert.equal(usualRoom(rw), "B");
assert.equal(usualRoom(undefined), undefined);

// New tests for the functions added in the current implementation

// Test today function (should return current date in ISO format)
// Use a fixed date to avoid flakiness across midnight
const fixedDate = new Date("2026-11-10");
const originalNow = globalThis.Date;
globalThis.Date = class extends Date {
  constructor() {
    super();
    return fixedDate;
  }
};
assert.equal(today(), "2026-11-10");
// Restore the original Date
globalThis.Date = originalNow;

// Test liveLessons function (should filter out removed lessons)
const dayWithRemoved = {
  date: "2026-09-15",
  dow: 2,
  lessons: [
    { hour: "1", begin: "08:00", end: "08:45", subject: "MAT", subjectName: "Matematika", teacher: "T1", teacherName: "Teacher 1", room: "101", roomName: "Math Room", group: "AJ_1" },
    { hour: "2", begin: "08:45", end: "09:30", subject: "ENG", subjectName: "English", teacher: "T2", teacherName: "Teacher 2", room: "102", roomName: "English Room", group: "AJ_1", removed: true }
  ]
};
const liveLessonsResult = liveLessons(dayWithRemoved);
assert.equal(liveLessonsResult.length, 1);
assert.equal(liveLessonsResult[0].subject, "MAT");

// Test groupFamilies function (should identify group families)
const testWeek = {
  term: "actual",
  hours: [{ caption: "1", begin: "08:00", end: "08:45" }],
  days: [
    {
      date: "2026-09-15",
      dow: 2,
      lessons: [
        { hour: "1", begin: "08:00", end: "08:45", subject: "MAT", subjectName: "Matematika", teacher: "T1", teacherName: "Teacher 1", room: "101", roomName: "Math Room", group: "AJ_1" },
        { hour: "2", begin: "08:45", end: "09:30", subject: "ENG", subjectName: "English", teacher: "T2", teacherName: "Teacher 2", room: "102", roomName: "English Room", group: "AJ_2" },
        { hour: "3", begin: "09:30", end: "10:15", subject: "SCI", subjectName: "Science", teacher: "T3", teacherName: "Teacher 3", room: "103", roomName: "Science Room", group: "NJ_1" }
      ]
    }
  ],
  fetchedAt: Date.now()
};
const groupFamiliesResult = groupFamilies(testWeek);
assert.ok(groupFamiliesResult);
assert.ok(Array.isArray(groupFamiliesResult));

// Test mergeWeeks function (should combine two weeks)
const weekA = {
  term: "actual",
  hours: [],
  days: [],
  fetchedAt: Date.now()
};
const weekB = {
  term: "next",
  hours: [],
  days: [],
  fetchedAt: Date.now()
};
const merged = mergeWeeks(weekA, weekB);
assert.equal(merged?.term, "actual");
assert.ok(merged?.days);
assert.ok(Array.isArray(merged.days));

// Test filterGroups function (should filter lessons by group)
const filtered = filterGroups(testWeek, ["AJ_1"]);
assert.ok(filtered);
assert.ok(filtered.days);
assert.ok(Array.isArray(filtered.days));
assert.ok(filtered.days[0].lessons);
assert.ok(Array.isArray(filtered.days[0].lessons));

// Test usualRoom function (should return the most frequent room)
const weekWithRooms = {
  term: "actual",
  hours: [],
  days: [
    {
      date: "2026-09-15",
      dow: 2,
      lessons: [
        { hour: "1", begin: "08:00", end: "08:45", subject: "MAT", subjectName: "Matematika", teacher: "T1", teacherName: "Teacher 1", room: "101", roomName: "Math Room", group: "AJ_1" },
        { hour: "2", begin: "08:45", end: "09:30", subject: "ENG", subjectName: "English", teacher: "T2", teacherName: "Teacher 2", room: "101", roomName: "Math Room", group: "AJ_2" },
        { hour: "3", begin: "09:30", end: "10:15", subject: "SCI", subjectName: "Science", teacher: "T3", teacherName: "Teacher 3", room: "102", roomName: "Science Room", group: "AJ_1" }
      ]
    }
  ],
  fetchedAt: Date.now()
};
assert.equal(usualRoom(weekWithRooms), "101");

// holidays: only what the weeks say
{
  const { holidayOf } = await import("../src/lib/model.ts");
  // Monday `mon` + 5 days; `off` = name per day index, null = a school day, "" = a day with nothing in it
  const week = (mon, off = []) => ({ term: "actual", hours: [], fetchedAt: 0, days: [0, 1, 2, 3, 4].map((i) => ({
    date: addDays(mon, i), dow: i + 1, ...(off[i] ? { off: off[i] } : {}), lessons: off[i] != null ? [] : [lesson({})] })) });
  const xmas = [week("2026-12-21", [null, null, "Vánoční prázdniny", "Vánoční prázdniny", "Vánoční prázdniny"]), week("2026-12-28", Array(5).fill("Vánoční prázdniny"))];
  assert.equal(holidayOf("2026-12-22", xmas), null, "a school day");
  assert.deepEqual(holidayOf("2026-12-27", xmas), { name: "Vánoční prázdniny", kind: "break", back: null }, "weekend inside a break, date unknown");
  const back = [xmas[1], week("2027-01-04")];
  assert.equal(holidayOf("2026-12-29", back).back, "2027-01-04");
  assert.equal(holidayOf("2026-12-29", [week("2026-12-28", Array(5).fill("Volno"))]).name, null, "the fallback word is not a name");
  assert.equal(holidayOf("2026-12-29", [week("2026-12-28", Array(5).fill("Holiday"))]).name, null);
  const one = [week("2027-01-04", [null, null, "Volno · Ředitelské volno"])];
  assert.deepEqual(holidayOf("2027-01-06", one), { name: "Ředitelské volno", kind: "day", back: "2027-01-07" });
  assert.deepEqual(holidayOf("2027-01-09", [week("2027-01-04"), week("2027-01-11")]), { name: null, kind: "weekend", back: "2027-01-11" });
  assert.equal(holidayOf("2027-07-14", [week("2027-07-12", Array(5).fill(""))]).kind, "break", "summer");
  assert.equal(holidayOf("2027-07-14", []), null, "no data, no claim");
  assert.equal(holidayOf("2027-03-03", [week("2027-03-01", Array(5).fill(""))]), null, "empty but unflagged days in term are not a holiday");
}

console.log("model tests ok");