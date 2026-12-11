import json

from normalization_service.parsers import parse_bytes


def test_parse_csv_bank_statement_infers_fields() -> None:
    csv = (
        "Date,Description,Amount,Currency,Reference\n"
        "2026-08-28,ABC LTD PMT INV-439,850000,RWF,\n"
        "2026-08-20,Invoice #439 ABC Ltd,850000,RWF,INV-439\n"
    )
    records = parse_bytes(
        csv.encode(),
        content_type="text/csv",
        tenant_id="t1",
        ingestion_id="ing1",
        source="bank",
        s3_key="t1/x.csv",
    )
    assert len(records) == 2
    payment = records[0]
    assert payment.amount.minor_units == 85_000_000
    assert payment.amount.currency == "RWF"
    assert payment.reference == "INV-439"
    assert payment.counterparty and payment.counterparty.normalized_name == "abc"


def test_parse_json_records_roundtrip() -> None:
    body = json.dumps(
        {"records": [{"amount": -42.5, "description": "Bank fee", "currency": "usd"}]}
    ).encode()
    records = parse_bytes(
        body,
        content_type="application/json",
        tenant_id="t1",
        ingestion_id="ing1",
        source="bank",
        s3_key="inline",
    )
    rec = records[0]
    assert rec.amount.minor_units == 4250
    assert rec.direction == "outbound"
    assert str(rec.type) == "fee"


def test_unsupported_content_type_returns_empty() -> None:
    assert (
        parse_bytes(
            b"%PDF-1.4",
            content_type="application/pdf",
            tenant_id="t",
            ingestion_id="i",
            source="pdf",
            s3_key="k",
        )
        == []
    )


def test_dates_day_first_unless_the_year_leads() -> None:
    from normalization_service.parsers import _parse_date

    for text, expected in {
        "2026-12-02": (12, 2),
        "2026/12/02": (12, 2),
        "2026-12-02T08:30:00Z": (12, 2),
        "02/12/2026": (12, 2),
        "2-12-2026": (12, 2),
        "2 Dec 2026": (12, 2),
        "2026-08-25": (8, 25),
    }.items():
        got = _parse_date(text)
        assert (got.year, got.month, got.day) == (2026, *expected), text
