from django.urls import path, include
from rest_framework.routers import DefaultRouter
from .views import LandingPageView, AdminHeroSectionViewSet, AdminFeatureViewSet
from . import moment_views as mv
from . import programs as pr
from .app_banners import AdminAppBannerViewSet, AppBannersView

router = DefaultRouter()
router.register(r'hero-admin', AdminHeroSectionViewSet, basename='hero-admin')
router.register(r'features-admin', AdminFeatureViewSet, basename='features-admin')
router.register(r'app-banners-admin', AdminAppBannerViewSet, basename='app-banners-admin')

urlpatterns = [
    path('landing-page/', LandingPageView.as_view(), name='landing-page'),
    path('app-banners/', AppBannersView.as_view(), name='app-banners'),
    # Natya Moments
    path('moments/', mv.MomentListView.as_view(), name='moments'),
    path('moments/<int:pk>/', mv.MomentDetailView.as_view(), name='moment-detail'),
    path('moments/<int:pk>/watched/', mv.MomentWatchedView.as_view(), name='moment-watched'),
    path('moments/<int:pk>/like/', mv.MomentLikeView.as_view(), name='moment-like'),
    path('moments/<int:pk>/comments/', mv.MomentCommentsView.as_view(), name='moment-comments'),
    path('moments/<int:pk>/comments/<int:cid>/', mv.MomentCommentDeleteView.as_view(), name='moment-comment'),
    path('moments/<int:pk>/comments/<int:cid>/report/', mv.MomentCommentReportView.as_view(), name='moment-comment-report'),
    path('moments/<int:pk>/comments/<int:cid>/block/', mv.MomentCommentBlockView.as_view(), name='moment-comment-block'),
    path('moments-admin/', mv.AdminMomentListView.as_view(), name='moments-admin'),
    path('moments-admin/upload/start/', mv.AdminMomentUploadStartView.as_view(), name='moments-admin-upload-start'),
    path('moments-admin/upload/finish/', mv.AdminMomentUploadFinishView.as_view(), name='moments-admin-upload-finish'),
    path('moments-admin/<int:pk>/', mv.AdminMomentDetailView.as_view(), name='moments-admin-detail'),
    path('moments-admin/<int:pk>/comments/', mv.AdminMomentCommentsView.as_view(), name='moments-admin-comments'),
    # Programs (events with photos and videos; cms/programs.py)
    path('programs/', pr.ProgramListView.as_view(), name='programs'),
    path('programs/<slug:slug>/', pr.ProgramDetailView.as_view(), name='program-detail'),
    path('programs-admin/', pr.AdminProgramListView.as_view(), name='programs-admin'),
    path('programs-admin/<int:pk>/', pr.AdminProgramDetailView.as_view(), name='programs-admin-detail'),
    path('programs-admin/<int:pk>/photos/', pr.AdminProgramPhotoView.as_view(), name='programs-admin-photos'),
    path('programs-admin/<int:pk>/videos/start/', pr.AdminProgramVideoStartView.as_view(), name='programs-admin-video-start'),
    path('programs-admin/<int:pk>/videos/finish/', pr.AdminProgramVideoFinishView.as_view(), name='programs-admin-video-finish'),
    path('programs-admin/<int:pk>/reorder/', pr.AdminProgramReorderView.as_view(), name='programs-admin-reorder'),
    path('programs-admin/<int:pk>/media/<int:mid>/', pr.AdminProgramMediaView.as_view(), name='programs-admin-media'),
    path('programs-admin/<int:pk>/media/<int:mid>/poster/', pr.AdminProgramPosterView.as_view(), name='programs-admin-poster'),
    path('programs-admin/<int:pk>/sections/', pr.AdminProgramSectionsView.as_view(), name='programs-admin-sections'),
    path('programs-admin/<int:pk>/sections/order/', pr.AdminProgramSectionOrderView.as_view(), name='programs-admin-section-order'),
    path('programs-admin/<int:pk>/sections/<int:sid>/', pr.AdminProgramSectionView.as_view(), name='programs-admin-section'),
    path('programs-admin/<int:pk>/photos/section/', pr.AdminProgramMoveToSectionView.as_view(), name='programs-admin-photos-section'),
    path('', include(router.urls)),
]
