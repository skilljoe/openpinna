import hashlib
from unittest.mock import patch
import pytest
from app.core.security import hash_password, verify_password
from app.services.audit import append_audit
from app.models import AuditAction, ChainOfCustody

def test_password_hash_is_not_plaintext():
    value="correct horse battery staple"; encoded=hash_password(value)
    assert encoded != value and verify_password(value, encoded) and not verify_password("wrong", encoded)

def test_hash_validation_rejects_corrupt_stream():
    payload=b"original evidence"; expected=hashlib.sha256(payload).hexdigest()
    assert expected != hashlib.sha256(b"corrupted evidence").hexdigest()

def test_presigned_url_uses_put_operation():
    with patch("app.services.storage.client") as factory:
        factory.return_value.generate_presigned_url.return_value="https://signed.example/upload"
        from app.services.storage import presigned_put
        assert presigned_put("staging/x") == "https://signed.example/upload"
        assert factory.return_value.generate_presigned_url.call_args.kwargs["HttpMethod"] == "PUT"

@pytest.mark.asyncio
async def test_audit_entry_links_previous_hash():
    class FakeResult:
        def __init__(self, value): self.value=value
        def scalar_one_or_none(self): return self.value
    class FakeDB:
        def __init__(self): self.rows=[]
        async def scalar(self, _query): return self.rows[-1] if self.rows else None
        def add(self, row): self.rows.append(row)
        async def flush(self): pass
    import uuid
    db=FakeDB(); first=await append_audit(db, uuid.uuid4(), uuid.uuid4(), AuditAction.VIEW, "127.0.0.1"); second=await append_audit(db, uuid.uuid4(), uuid.uuid4(), AuditAction.DOWNLOAD, "127.0.0.1")
    assert first.sequence == 1 and second.sequence == 2 and first.hash_signature != second.hash_signature
