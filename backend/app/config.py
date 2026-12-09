from pydantic_settings import BaseSettings, SettingsConfigDict


class Settings(BaseSettings):
    app_name: str = "MashupMatcher API"
    redis_url: str = "redis://localhost:6379/0"
    storage_dir: str = "./storage/uploads"
    stems_dir: str = "./storage/stems"
    demucs_model: str = "htdemucs"
    max_upload_mb: int = 50
    allowed_extensions: tuple[str, ...] = (".mp3", ".wav", ".flac")

    model_config = SettingsConfigDict(env_file=".env", extra="ignore")


settings = Settings()