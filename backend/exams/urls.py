from django.urls import path

from . import views_student as student
from . import views_teacher as teacher

urlpatterns = [
    # Teachers and admins
    path('manage/', teacher.ExamListView.as_view(), name='exam-manage-list'),
    path('manage/classes/', teacher.ExamClassesView.as_view(), name='exam-manage-classes'),
    path('manage/papers/<int:pk>/', teacher.ExamPaperView.as_view(), name='exam-manage-paper'),
    path('manage/<int:pk>/', teacher.ExamDetailView.as_view(), name='exam-manage-detail'),
    path('manage/<int:pk>/questions/', teacher.ExamQuestionsView.as_view(), name='exam-manage-questions'),
    path('manage/<int:pk>/questions/order/', teacher.ExamQuestionOrderView.as_view(), name='exam-manage-order'),
    path('manage/<int:pk>/questions/<int:question_id>/', teacher.ExamQuestionView.as_view(), name='exam-manage-question'),
    path('manage/<int:pk>/questions/<int:question_id>/image/', teacher.ExamQuestionImageView.as_view(), name='exam-manage-image'),
    path('manage/<int:pk>/students/', teacher.ExamStudentsView.as_view(), name='exam-manage-students'),
    path('manage/<int:pk>/practical-marks/', teacher.ExamPracticalMarksView.as_view(), name='exam-manage-practical'),
    path('manage/<int:pk>/<str:action>/', teacher.ExamActionView.as_view(), name='exam-manage-action'),

    # Students
    path('', student.MyExamsView.as_view(), name='my-exams'),
    path('todo/', student.MyExamsTodoView.as_view(), name='my-exams-todo'),
    path('<int:pk>/', student.MyExamView.as_view(), name='my-exam'),
    path('<int:pk>/start/', student.StartExamView.as_view(), name='my-exam-start'),
    path('attempts/<int:pk>/', student.AttemptView.as_view(), name='exam-attempt'),
    path('attempts/<int:pk>/time/', student.AttemptTimeView.as_view(), name='exam-attempt-time'),
    path('attempts/<int:pk>/submit/', student.SubmitAttemptView.as_view(), name='exam-attempt-submit'),
    path('attempts/<int:pk>/answers/<int:question_id>/', student.AnswerView.as_view(), name='exam-answer'),
    path('attempts/<int:pk>/answers/<int:question_id>/files/', student.AnswerFilesView.as_view(), name='exam-answer-files'),
    path('attempts/<int:pk>/answers/<int:question_id>/upload-link/', student.AnswerUploadLinkView.as_view(), name='exam-answer-upload-link'),
    path('attempts/<int:pk>/answers/<int:question_id>/upload-done/', student.AnswerUploadDoneView.as_view(), name='exam-answer-upload-done'),
    path('attempts/<int:pk>/files/<int:file_id>/', student.AnswerFileView.as_view(), name='exam-answer-file'),
]
