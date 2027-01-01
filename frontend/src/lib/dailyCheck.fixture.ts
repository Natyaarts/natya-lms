import type { DailyCheck, DailyClass } from "./dailyCheck";

const base: Omit<DailyClass, "id" | "title" | "teacher_id" | "teacher_name" | "state" | "attendance_added" | "report_added" | "has_recording" | "students" | "counts"> = {
  course_id: 1, course_title: "Bharatanatyam L1", batch_id: 248, batch_label: "Group Batch #248",
  teacher_phone: "+919800000009", mentor_name: "", scheduled_start: "2027-01-01T00:30:00Z", duration_minutes: 60,
  status: "COMPLETED", attendance_by: "", attendance_at: null, report_by: "", report_at: null,
  recording_status: "NONE", not_held_reason: "", excuse_reason: "",
};

export const DAY: DailyCheck = {
  date: "2027-01-01", today: "2027-01-01", timezone: "Asia/Kolkata", generated_at: "2027-01-01T11:00:00Z",
  summary: {
    classes: 3, finished: 2, live: 0, upcoming: 0, cancelled: 1, not_held: 0, excused: 0,
    attendance_missing: 1, report_missing: 2, recording_missing: 1,
    students: 3, students_present: 1, students_absent: 1, students_not_verified: 1, students_excused: 0,
  },
  classes: [
    {
      ...base, id: 10, title: "Tara", teacher_id: 5, teacher_name: "Thara K", state: "finished",
      attendance_added: false, report_added: false, has_recording: false,
      students: [{ id: 1, name: "Anu", phone: "+919800000001", status: "NOT_VERIFIED", minutes: 0, by_teacher: false, in_batch: true }],
      counts: { students: 1, present: 0, late: 0, absent: 0, not_verified: 1, excused: 0 },
    },
    {
      ...base, id: 11, title: "Live class", teacher_id: 6, teacher_name: "Priji C", state: "finished",
      scheduled_start: "2027-01-01T03:00:00Z", batch_label: "Group Batch #682",
      attendance_added: true, attendance_by: "Priji C", attendance_at: "2027-01-01T04:10:00Z",
      report_added: false, has_recording: true,
      students: [
        { id: 2, name: "Bala", phone: "", status: "ABSENT", minutes: 0, by_teacher: true, in_batch: true },
        { id: 3, name: "Chitra", phone: "+919800000003", status: "PRESENT", minutes: 55, by_teacher: true, in_batch: true },
      ],
      counts: { students: 2, present: 1, late: 0, absent: 1, not_verified: 0, excused: 0 },
    },
    {
      ...base, id: 12, title: "Cancelled one", teacher_id: 5, teacher_name: "Thara K", state: "cancelled",
      status: "CANCELLED", attendance_added: false, report_added: false, has_recording: false, students: [],
      counts: { students: 0, present: 0, late: 0, absent: 0, not_verified: 0, excused: 0 },
    },
  ],
  teachers: [
    { teacher_id: 5, name: "Thara K", phone: "+919800000009", classes: 2, finished: 1, attendance_missing: 1, report_missing: 1 },
    { teacher_id: 6, name: "Priji C", phone: "", classes: 1, finished: 1, attendance_missing: 0, report_missing: 1 },
  ],
  week: Array.from({ length: 7 }, (_, i) => ({
    date: `2026-12-${String(26 + i).padStart(2, "0")}`.replace("2026-12-32", "2027-01-01"),
    classes: 2, finished: 2, attendance_missing: i === 6 ? 1 : 0, report_missing: i === 6 ? 2 : 0,
  })),
};
