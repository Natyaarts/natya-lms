from django.contrib import admin

from .models import Exam, ExamAttempt


@admin.register(Exam)
class ExamAdmin(admin.ModelAdmin):
    """Read-only overview. Exams are set and marked on the website's Exams page."""
    list_display = ('title', 'kind', 'status', 'starts_at', 'ends_at', 'results_published_at', 'created_by')
    list_filter = ('kind', 'status')
    search_fields = ('title',)

    def has_add_permission(self, request):
        return False

    def has_change_permission(self, request, obj=None):
        return False

    def has_delete_permission(self, request, obj=None):
        return False


@admin.register(ExamAttempt)
class ExamAttemptAdmin(ExamAdmin):
    list_display = ('exam', 'student', 'number', 'status', 'score', 'max_score', 'passed', 'submitted_at')
    list_filter = ('status', 'exam__kind')
    search_fields = ('exam__title', 'student__username')
