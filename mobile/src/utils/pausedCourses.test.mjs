// Unit tests for the paused-course list shown on My Learning.
// Run: npm run test:unit   (Node's built-in test runner; no extra dependencies)
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { normalizePausedCourses, PAUSED_MESSAGE } from './pausedCourses.ts';

test('keeps paused courses with their title and the server message', () => {
  const rows = normalizePausedCourses([
    { course_id: 7, course_title: 'G 76 BNJ', message: PAUSED_MESSAGE, code: 'course_access_paused' },
  ]);
  assert.deepEqual(rows, [{ course_id: 7, course_title: 'G 76 BNJ', message: PAUSED_MESSAGE }]);
});

test('falls back to the standard message and a course number', () => {
  assert.deepEqual(normalizePausedCourses([{ course_id: 9 }]), [
    { course_id: 9, course_title: 'Course #9', message: PAUSED_MESSAGE },
  ]);
});

test('anything else means no paused courses', () => {
  assert.deepEqual(normalizePausedCourses(undefined), []);
  assert.deepEqual(normalizePausedCourses({ detail: 'Not found.' }), []);
  assert.deepEqual(normalizePausedCourses([null, { course_id: '7' }, 'x']), []);
});

test('the message matches the website and server wording', () => {
  assert.equal(PAUSED_MESSAGE, 'Your access to this course is paused, please contact the academy.');
});
