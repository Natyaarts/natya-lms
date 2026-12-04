"""
Big recordings go from the website straight to file storage (S3), not through this server:
the server gives a link that only allows putting that one file there, and checks the file
once it has arrived. Lesson videos are uploaded the same way (courses get_upload_url).
"""
import logging

import boto3
from botocore.config import Config
from botocore.exceptions import BotoCoreError, ClientError
from django.conf import settings

logger = logging.getLogger(__name__)

# Long enough to start sending a big video on a slow connection.
PUT_LINK_SECONDS = 3 * 60 * 60


def _client():
    options = {
        "region_name": settings.AWS_S3_REGION_NAME or "ap-south-1",
        "config": Config(signature_version="s3v4"),
    }
    if settings.AWS_ACCESS_KEY_ID and settings.AWS_SECRET_ACCESS_KEY:
        options["aws_access_key_id"] = settings.AWS_ACCESS_KEY_ID
        options["aws_secret_access_key"] = settings.AWS_SECRET_ACCESS_KEY
    return boto3.client("s3", **options)


def put_link(name, content_type):
    """A link the browser can PUT this one file to, with exactly this content type."""
    return _client().generate_presigned_url(
        "put_object",
        Params={"Bucket": settings.AWS_STORAGE_BUCKET_NAME, "Key": name, "ContentType": content_type},
        ExpiresIn=PUT_LINK_SECONDS,
    )


def arrived(name):
    """(size in bytes, first 32 bytes) of an uploaded file, or (None, b"") when it is not there."""
    client = _client()
    bucket = settings.AWS_STORAGE_BUCKET_NAME
    try:
        size = client.head_object(Bucket=bucket, Key=name)["ContentLength"]
        start = client.get_object(Bucket=bucket, Key=name, Range="bytes=0-31")["Body"].read() if size else b""
    except (ClientError, BotoCoreError):
        return None, b""
    return size, start


def remove(name):
    """Takes away an uploaded file that is not kept. A failure only leaves an unused file behind."""
    try:
        _client().delete_object(Bucket=settings.AWS_STORAGE_BUCKET_NAME, Key=name)
    except (ClientError, BotoCoreError):
        logger.warning("Exam upload %s could not be removed", name, exc_info=True)
