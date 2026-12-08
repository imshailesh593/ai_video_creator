import re
import shutil
from pathlib import Path

from .settings import Settings

_KEY = re.compile(r"^[a-z0-9][a-z0-9/_.-]*$")


def check_key(key: str) -> str:
    if not _KEY.match(key) or ".." in key or len(key) > 300:
        raise ValueError(f"Invalid storage key: {key!r}")
    return key


class LocalStorage:
    """Development only: a folder shared with the API."""

    def __init__(self, root: Path):
        self.root = root

    def _path(self, key: str) -> Path:
        return self.root / check_key(key)

    def exists(self, key: str) -> bool:
        return self._path(key).is_file()

    def put_file(self, key: str, source: Path, content_type: str) -> None:
        target = self._path(key)
        target.parent.mkdir(parents=True, exist_ok=True)
        # Copy then rename, so a half-written file is never seen as finished.
        partial = target.with_name(target.name + ".part")
        shutil.copyfile(source, partial)
        partial.replace(target)

    def get_file(self, key: str, target: Path) -> None:
        shutil.copyfile(self._path(key), target)


class R2Storage:
    def __init__(self, settings: Settings):
        import boto3

        self.bucket = settings.r2_bucket
        self.client = boto3.client(
            "s3",
            endpoint_url=f"https://{settings.r2_account_id}.r2.cloudflarestorage.com",
            aws_access_key_id=settings.r2_access_key_id,
            aws_secret_access_key=settings.r2_secret_access_key,
            region_name="auto",
        )

    def exists(self, key: str) -> bool:
        from botocore.exceptions import ClientError

        try:
            self.client.head_object(Bucket=self.bucket, Key=check_key(key))
            return True
        except ClientError as error:
            if error.response["ResponseMetadata"]["HTTPStatusCode"] == 404:
                return False
            raise

    def put_file(self, key: str, source: Path, content_type: str) -> None:
        self.client.upload_file(str(source), self.bucket, check_key(key), ExtraArgs={"ContentType": content_type})

    def get_file(self, key: str, target: Path) -> None:
        self.client.download_file(self.bucket, check_key(key), str(target))


def create_storage(settings: Settings):
    return R2Storage(settings) if settings.storage == "r2" else LocalStorage(settings.storage_dir)
