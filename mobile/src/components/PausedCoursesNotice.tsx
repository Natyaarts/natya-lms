import React from 'react';
import { View, Text, StyleSheet } from 'react-native';
import Icon from './Icon';
import { colors, spacing, radius } from '../theme';
import type { PausedCourse } from '../utils/pausedCourses';

// One card per course an admin has paused for this student, with the paused message.
export default function PausedCoursesNotice({ courses }: { courses: PausedCourse[] }) {
  if (courses.length === 0) return null;
  return (
    <View style={styles.wrap}>
      {courses.map((c) => (
        <View key={c.course_id} style={styles.card} accessibilityRole="text">
          <Icon name="pause" size={18} color="#FCD34D" />
          <View style={styles.textWrap}>
            <Text style={styles.title}>{c.course_title}</Text>
            <Text style={styles.message}>{c.message}</Text>
          </View>
        </View>
      ))}
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: { gap: spacing.sm, marginBottom: spacing.lg },
  card: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: spacing.md,
    padding: spacing.lg,
    borderRadius: radius.lg,
    borderWidth: 1,
    borderColor: 'rgba(245,158,11,0.35)',
    backgroundColor: 'rgba(245,158,11,0.10)',
  },
  textWrap: { flex: 1 },
  title: { color: colors.text, fontSize: 15, fontWeight: '700' },
  message: { color: '#FDE68A', fontSize: 13, marginTop: 2, lineHeight: 18 },
});
