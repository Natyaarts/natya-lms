from rest_framework.views import APIView
from rest_framework.response import Response
from rest_framework import viewsets
from users.permissions import IsSuperAdminOrAdmin
from .models import HeroSection, Feature
from users.models import AdminAuditLog
from .serializers import AdminHeroSectionSerializer, HeroSectionSerializer, FeatureSerializer

class LandingPageView(APIView):
    def get(self, request, *args, **kwargs):
        # Get or create the first HeroSection
        hero, created = HeroSection.objects.get_or_create(id=1)
        features = Feature.objects.all()
        
        return Response({
            'hero': HeroSectionSerializer(hero).data,
            'features': FeatureSerializer(features, many=True).data
        })

class AdminHeroSectionViewSet(viewsets.ModelViewSet):
    queryset = HeroSection.objects.all()
    serializer_class = AdminHeroSectionSerializer
    permission_classes = [IsSuperAdminOrAdmin]

    def list(self, request, *args, **kwargs):
        # The homepage has one settings row; make sure it exists before the admin edits it.
        HeroSection.objects.get_or_create(id=1)
        return super().list(request, *args, **kwargs)

    def perform_update(self, serializer):
        before = serializer.instance.preview_video.name if serializer.instance.preview_video else None
        hero = serializer.save()
        after = hero.preview_video.name if hero.preview_video else None
        AdminAuditLog.record(
            actor=self.request.user,
            action='HOMEPAGE_CONTENT_UPDATED',
            target_type='HeroSection',
            target_id=str(hero.id),
            description=f"Admin {self.request.user.username} updated the homepage content",
            metadata={'preview_video_changed': before != after, 'preview_video': after},
        )

class AdminFeatureViewSet(viewsets.ModelViewSet):
    queryset = Feature.objects.all().order_by('order')
    serializer_class = FeatureSerializer
    permission_classes = [IsSuperAdminOrAdmin]
