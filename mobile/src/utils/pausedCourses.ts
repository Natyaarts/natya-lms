// Courses an admin has paused for the signed-in student (GET courses/paused/).
// The app shows them with this message instead of the course simply disappearing.

export const PAUSED_MESSAGE = 'Your access to this course is paused, please contact the academy.';

export interface PausedCourse {
  course_id: number;
  course_title: string;
  message: string;
}

// Keeps only well-formed rows; any other response (error page, old server) means "none".
export function normalizePausedCourses(data: unknown): PausedCourse[] {
  if (!Array.isArray(data)) return [];
  return data
    .filter((row) => row && typeof row === 'object' && typeof (row as any).course_id === 'number')
    .map((row: any) => ({
      course_id: row.course_id,
      course_title: String(row.course_title || `Course #${row.course_id}`),
      message: String(row.message || PAUSED_MESSAGE),
    }));
}
