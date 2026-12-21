from django.urls import path, include
from rest_framework.routers import DefaultRouter
from .views import LandingPageView, AdminHeroSectionViewSet, AdminFeatureViewSet
from . import moment_views as mv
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
    path('moments/<int:pk>/like/', mv.MomentLikeView.as_view(), name='moment-like'),
    path('moments/<int:pk>/comments/', mv.MomentCommentsView.as_view(), name='moment-comments'),
    path('moments/<int:pk>/comments/<int:cid>/', mv.MomentCommentDeleteView.as_view(), name='moment-comment'),
    path('moments/<int:pk>/comments/<int:cid>/report/', mv.MomentCommentReportView.as_view(), name='moment-comment-report'),
    path('moments-admin/', mv.AdminMomentListView.as_view(), name='moments-admin'),
    path('moments-admin/upload/start/', mv.AdminMomentUploadStartView.as_view(), name='moments-admin-upload-start'),
    path('moments-admin/upload/finish/', mv.AdminMomentUploadFinishView.as_view(), name='moments-admin-upload-finish'),
    path('moments-admin/<int:pk>/', mv.AdminMomentDetailView.as_view(), name='moments-admin-detail'),
    path('moments-admin/<int:pk>/comments/', mv.AdminMomentCommentsView.as_view(), name='moments-admin-comments'),
    path('', include(router.urls)),
]
