"""
Pydantic models for browser use request validation and response schemas.
"""

from typing import Any, List, Literal, Optional

from pydantic import BaseModel, Field

DialogAction = Literal["dismiss", "accept"]


class URLRequest(BaseModel):
    url: str
    session_id: str
    dialog_action: Optional[DialogAction] = None
    dialog_prompt_text: Optional[str] = Field(default=None, max_length=512)


class SessionInitiateRequest(BaseModel):
    browser_args: Optional[List[str]] = None
    dialog_action: Optional[DialogAction] = None
    dialog_prompt_text: Optional[str] = Field(default=None, max_length=512)


class SessionResponse(BaseModel):
    session_id: str


class ElementRequest(BaseModel):
    session_id: str
    index: int
    dialog_action: Optional[DialogAction] = None
    dialog_prompt_text: Optional[str] = Field(default=None, max_length=512)
    settle_ms: Optional[int] = Field(default=None, ge=0, le=5000)


class InputTextRequest(BaseModel):
    session_id: str
    index: int
    text: str
    dialog_action: Optional[DialogAction] = None
    dialog_prompt_text: Optional[str] = Field(default=None, max_length=512)


class SendKeyRequest(BaseModel):
    session_id: str
    key: str
    dialog_action: Optional[DialogAction] = None
    dialog_prompt_text: Optional[str] = Field(default=None, max_length=512)


class ScrollRequest(BaseModel):
    session_id: str
    x: Optional[int] = 0
    y: Optional[int] = 500
    dialog_action: Optional[DialogAction] = None
    dialog_prompt_text: Optional[str] = Field(default=None, max_length=512)


class StateRequest(BaseModel):
    session_id: str
    dialog_action: Optional[DialogAction] = None
    dialog_prompt_text: Optional[str] = Field(default=None, max_length=512)
    settle_ms: Optional[int] = Field(default=None, ge=0, le=5000)


class ScrollToTextRequest(BaseModel):
    session_id: str
    text: str
    dialog_action: Optional[DialogAction] = None
    dialog_prompt_text: Optional[str] = Field(default=None, max_length=512)


class DownloadStatusRequest(BaseModel):
    session_id: str
    download_id: str


class SelectDropdownOptionRequest(BaseModel):
    session_id: str
    index: int
    option_index: str
    dialog_action: Optional[DialogAction] = None
    dialog_prompt_text: Optional[str] = Field(default=None, max_length=512)


class NewTabRequest(BaseModel):
    session_id: str
    url: Optional[str] = None
    dialog_action: Optional[DialogAction] = None
    dialog_prompt_text: Optional[str] = Field(default=None, max_length=512)


class SwitchTabRequest(BaseModel):
    session_id: str
    target_id: str
    dialog_action: Optional[DialogAction] = None
    dialog_prompt_text: Optional[str] = Field(default=None, max_length=512)


class CloseTabRequest(BaseModel):
    session_id: str
    target_id: str
    dialog_action: Optional[DialogAction] = None
    dialog_prompt_text: Optional[str] = Field(default=None, max_length=512)


class BrowserOpsResult(BaseModel):
    output: str = ""
    error: Optional[str] = None
    screenshot: Optional[str] = None
    dialogs: List[dict[str, Any]] = Field(default_factory=list)

    def __str__(self):
        return f"Error: {self.error}" if self.error else self.output
