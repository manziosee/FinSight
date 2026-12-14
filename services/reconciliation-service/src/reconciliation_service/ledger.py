"""The transactions ledger: how stored records read to a person, and cash insights.

Pure functions over records, so the numbers people act on are easy to test.
"""

from __future__ import annotations

import datetime as dt
import re
from collections import defaultdict
from collections.abc import Iterable, Sequence
from typing import Any

from sqlalchemy import Select, and_, case, func, or_, select
from sqlalchemy.sql import ColumnElement

from reconciliation_service.models import StoredRecord as R

# Documents describe money owed; everything else is money that moved.
DOCUMENT_TYPES = ("invoice", "order", "ledger_entry")
STATUSES = ("open", "partially_paid", "paid", "matched", "unmatched", "recorded")
AGING_BUCKETS = ((30, "0-30"), (60, "31-60"), (90, "61-90"), (None, "90+"))
_DESCRIPTION_KEYS = ("description", "details", "narration", "narrative", "memo", "particulars")
_PARTY_KEYS = ("counterparty", "customer", "client", "vendor", "supplier", "payee", "payer", "name")
_OUTBOUND_TYPES = ("fee", "payout")
_ISO_DATE = re.compile(r"(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})\b")


def facts_from_raw(type_: str, raw: dict | None) -> dict[str, str | None]:
    """Direction, description and counterparty name read from an original row (older records)."""
    row = {str(k).strip().lower(): str(v).strip() for k, v in (raw or {}).items() if v is not None}

    def first(keys: Iterable[str]) -> str | None:
        return next((row[k] for k in keys if row.get(k)), None)

    amount = row.get("amount", "")
    spent = amount.startswith(("-", "(")) or bool(row.get("debit") and not row.get("credit"))
    name = first(_PARTY_KEYS)
    return {
        "direction": "outbound" if spent or type_ in _OUTBOUND_TYPES else "inbound",
        "description": first(_DESCRIPTION_KEYS),
        "counterparty_name": name[:255] if name else None,
    }


def corrected_date(raw: dict | None, stored: dt.datetime) -> dt.datetime | None:
    """The right moment for a record whose ISO date was read day-first (2026-12-02 stored as
    12 February), or None when nothing is wrong. The time of day is kept."""
    for key, value in (raw or {}).items():
        m = _ISO_DATE.match(str(value).strip())
        if not m or not any(word in str(key).lower() for word in ("date", "posted")):
            continue
        year, month, day = map(int, m.groups())
        if month == day or day > 12 or not 1 <= month <= 12:
            return None
        swapped = dt.date(year, day, month)
        # within a day, because the stored time may have been shifted between time zones
        if abs((stored.date() - swapped).days) > 1:
            return None
        return stored + (dt.date(year, month, day) - swapped)
    return None


def open_minor(r: R) -> int:
    """What is still owed on an invoice (0 for anything else)."""
    if r.type != "invoice" or r.matched:
        return 0
    return max(0, r.amount_minor - (r.applied_minor or 0))


def status_of(r: R) -> str:
    if r.type == "invoice":
        if r.matched:
            return "paid"
        return "partially_paid" if r.applied_minor else "open"
    if r.type == "payment":
        return "matched" if r.matched else "unmatched"
    return "recorded"


_OPEN_SQL = case(
    (
        and_(R.type == "invoice", R.matched.is_(False), R.amount_minor > R.applied_minor),
        R.amount_minor - R.applied_minor,
    ),
    else_=0,
)


def _status_clause(status: str) -> ColumnElement[bool]:
    invoice, payment = R.type == "invoice", R.type == "payment"
    return {
        "open": and_(invoice, R.matched.is_(False), R.applied_minor == 0),
        "partially_paid": and_(invoice, R.matched.is_(False), R.applied_minor > 0),
        "paid": and_(invoice, R.matched.is_(True)),
        "matched": and_(payment, R.matched.is_(True)),
        "unmatched": and_(payment, R.matched.is_(False)),
        "recorded": R.type.not_in(("invoice", "payment")),
    }[status]


def ledger_filters(
    tenant_id: str,
    *,
    q: str | None = None,
    type_: str | None = None,
    statuses: Sequence[str] = (),
    currency: str | None = None,
    flagged: bool | None = None,
    date_from: dt.date | None = None,
    date_to: dt.date | None = None,
) -> list[ColumnElement[bool]]:
    where: list[ColumnElement[bool]] = [R.tenant_id == tenant_id]
    # Every word must appear somewhere, so "kigali 440" finds Kigali Foods' INV-440.
    for word in (q or "").split():
        where.append(
            or_(
                *(
                    col.icontains(word, autoescape=True)
                    for col in (R.reference, R.counterparty_name, R.counterparty, R.description)
                )
            )
        )
    if type_:
        where.append(R.type == type_)
    if statuses:
        where.append(or_(*(_status_clause(s) for s in statuses)))
    if currency:
        where.append(R.currency == currency.upper())
    if flagged is not None:
        where.append(R.flagged_at.is_not(None) if flagged else R.flagged_at.is_(None))
    if date_from:
        where.append(R.occurred_at >= _midnight(date_from))
    if date_to:
        where.append(R.occurred_at < _midnight(date_to + dt.timedelta(days=1)))
    return where


def totals_query(where: Sequence[ColumnElement[bool]]) -> Select:
    """Per-currency totals; currencies are never added together."""
    moved = R.type.not_in(DOCUMENT_TYPES)

    def total(*conds: ColumnElement[bool]) -> ColumnElement[Any]:
        return func.coalesce(func.sum(case((and_(*conds), R.amount_minor), else_=0)), 0)

    return (
        select(
            R.currency,
            func.count(),
            total(moved, R.direction == "inbound"),
            total(moved, R.direction == "outbound"),
            total(R.type == "invoice"),
            func.coalesce(func.sum(_OPEN_SQL), 0),
        )
        .where(*where)
        .group_by(R.currency)
        .order_by(func.count().desc(), R.currency)
    )


def _midnight(day: dt.date) -> dt.datetime:
    return dt.datetime.combine(day, dt.time.min, tzinfo=dt.UTC)


def _last_months(today: dt.date, count: int) -> list[str]:
    year, month, out = today.year, today.month, []
    for _ in range(count):
        out.append(f"{year:04d}-{month:02d}")
        year, month = (year, month - 1) if month > 1 else (year - 1, 12)
    return out[::-1]


def cash_insights(
    records: Iterable[Any],
    *,
    today: dt.date,
    months: int = 6,
    days_to_pay: Sequence[float] = (),
) -> dict[str, Any]:
    """Invoiced vs received over time, how old unpaid invoices are, and who owes the most.

    ``records`` all share one currency. Ages count from the invoice date: files rarely carry
    a due date, so nothing here claims an invoice is contractually overdue.
    """
    month_keys = _last_months(today, months)
    monthly = {
        m: {"month": m, "invoiced_minor": 0, "money_in_minor": 0, "money_out_minor": 0}
        for m in month_keys
    }
    aging = {label: {"bucket": label, "open_minor": 0, "invoices": 0} for _, label in AGING_BUCKETS}
    owed: dict[str, dict[str, Any]] = defaultdict(
        lambda: {"name": "", "open_minor": 0, "invoices": 0, "oldest_days": 0}
    )
    invoiced = owed_total = owed_over_30 = money_in = money_out = 0

    for r in records:
        bucket = monthly.get(r.occurred_at.strftime("%Y-%m"))
        if r.type == "invoice":
            invoiced += r.amount_minor
            if bucket:
                bucket["invoiced_minor"] += r.amount_minor
            owing = open_minor(r)
            if not owing:
                continue
            age = max(0, (today - r.occurred_at.date()).days)
            label = next(lb for limit, lb in AGING_BUCKETS if limit is None or age <= limit)
            aging[label]["open_minor"] += owing
            aging[label]["invoices"] += 1
            owed_total += owing
            owed_over_30 += owing if age > 30 else 0
            who = owed[r.counterparty or ""]
            who["name"] = r.counterparty_name or r.counterparty or "Unknown"
            who["open_minor"] += owing
            who["invoices"] += 1
            who["oldest_days"] = max(who["oldest_days"], age)
        elif r.type not in DOCUMENT_TYPES:
            if r.direction == "outbound":
                money_out += r.amount_minor
                if bucket:
                    bucket["money_out_minor"] += r.amount_minor
            else:
                money_in += r.amount_minor
                if bucket:
                    bucket["money_in_minor"] += r.amount_minor

    return {
        "invoiced_minor": invoiced,
        "collected_minor": invoiced - owed_total,
        "open_minor": owed_total,
        "open_over_30_days_minor": owed_over_30,
        "money_in_minor": money_in,
        "money_out_minor": money_out,
        "collection_rate": round((invoiced - owed_total) / invoiced, 4) if invoiced else None,
        "average_days_to_pay": round(sum(days_to_pay) / len(days_to_pay), 1)
        if days_to_pay
        else None,
        "monthly": [monthly[m] for m in month_keys],
        "aging": list(aging.values()),
        "top_debtors": sorted(owed.values(), key=lambda d: -d["open_minor"])[:5],
    }


def days_to_pay(
    when: dict[str, dt.datetime], pairs: Iterable[tuple[str, Sequence[str] | None]]
) -> dict[str, float]:
    """Days from each matched invoice to the last payment towards it, by invoice id."""
    waits: dict[str, float] = {}
    for pid, iids in pairs:
        for iid in iids or []:
            if pid in when and iid in when:
                waited = (when[pid] - when[iid]).total_seconds() / 86400
                waits[iid] = max(waits.get(iid, 0.0), waited)
    return waits


def counterparty_keys(
    records: Iterable[Any], pairs: Iterable[tuple[str, Sequence[str] | None]]
) -> dict[str, str]:
    """Whose record each one is, by record id ("" = no name).

    A payment that was matched belongs to the customer on its invoice: bank lines often carry
    a different spelling, or no name at all.
    """
    keys = {r.id: r.counterparty or "" for r in records}
    for pid, iids in pairs:
        if pid in keys and iids:
            keys[pid] = keys.get(iids[0]) or keys[pid]
    return keys


def counterparty_directory(
    records: Iterable[Any],
    pairs: Sequence[tuple[str, Sequence[str] | None]],
    *,
    today: dt.date,
) -> dict[str, dict[str, Any]]:
    """One entry per customer or supplier, keyed by their normalized name ("" = no name).
    ``records`` all share one currency."""
    rows = list(records)
    keys = counterparty_keys(rows, pairs)
    waits = days_to_pay({r.id: r.occurred_at for r in rows}, pairs)
    out: dict[str, dict[str, Any]] = {}
    paid_in: dict[str, list[float]] = defaultdict(list)

    for r in rows:
        key = keys[r.id]
        p = out.setdefault(
            key,
            {
                "key": key,
                "name": "",
                "invoices": 0,
                "invoiced_minor": 0,
                "open_invoices": 0,
                "open_minor": 0,
                "open_over_30_days_minor": 0,
                "oldest_days": None,
                "aging": [
                    {"bucket": label, "open_minor": 0, "invoices": 0} for _, label in AGING_BUCKETS
                ],
                "money_in_minor": 0,
                "money_out_minor": 0,
                "last_payment_at": None,
            },
        )
        if r.counterparty == key and r.counterparty_name and not p["name"]:
            p["name"] = r.counterparty_name
        if r.type == "invoice":
            p["invoices"] += 1
            p["invoiced_minor"] += r.amount_minor
            if r.id in waits:
                paid_in[key].append(waits[r.id])
            owing = open_minor(r)
            if not owing:
                continue
            age = max(0, (today - r.occurred_at.date()).days)
            i = next(i for i, (limit, _) in enumerate(AGING_BUCKETS) if not limit or age <= limit)
            p["aging"][i]["open_minor"] += owing
            p["aging"][i]["invoices"] += 1
            p["open_invoices"] += 1
            p["open_minor"] += owing
            p["open_over_30_days_minor"] += owing if age > 30 else 0
            p["oldest_days"] = max(p["oldest_days"] or 0, age)
        elif r.type not in DOCUMENT_TYPES:
            if r.direction == "outbound":
                p["money_out_minor"] += r.amount_minor
            else:
                p["money_in_minor"] += r.amount_minor
                p["last_payment_at"] = max(p["last_payment_at"] or r.occurred_at, r.occurred_at)

    for key, p in out.items():
        p["name"] = p["name"] or key
        waited = paid_in[key]
        p["average_days_to_pay"] = round(sum(waited) / len(waited), 1) if waited else None
    return out
