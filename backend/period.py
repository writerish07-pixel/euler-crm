"""Calendar period helpers for month/year registers (MTD / YTD / any month)."""
from __future__ import annotations

import calendar
import re
from dataclasses import dataclass
from datetime import datetime, timedelta, timezone
try:
    from zoneinfo import ZoneInfo
    IST = ZoneInfo("Asia/Kolkata")
except Exception:  # pragma: no cover
    IST = timezone(timedelta(hours=5, minutes=30))

_MONTH_RE = re.compile(r"^\d{4}-(0[1-9]|1[0-2])$")
_YEAR_RE = re.compile(r"^\d{4}$")


@dataclass(frozen=True)
class Period:
    kind: str  # all | month | year
    month: str = ""  # YYYY-MM
    year: str = ""  # YYYY
    start: str = ""  # YYYY-MM-DD inclusive
    end: str = ""  # YYYY-MM-DD inclusive
    label: str = "All"

    @property
    def is_all(self) -> bool:
        return self.kind == "all"


def utc_today() -> str:
    return datetime.now(timezone.utc).strftime("%Y-%m-%d")


def utc_month() -> str:
    return datetime.now(timezone.utc).strftime("%Y-%m")


def utc_year() -> str:
    return datetime.now(timezone.utc).strftime("%Y")


def ist_now() -> datetime:
    return datetime.now(timezone.utc).astimezone(IST)


def ist_today() -> str:
    """Dealer calendar day in India — not UTC (00:00–05:29 IST is still yesterday UTC)."""
    return ist_now().strftime("%Y-%m-%d")


def ist_month() -> str:
    return ist_now().strftime("%Y-%m")


def ist_year() -> str:
    return ist_now().strftime("%Y")


def month_end(ym: str) -> str:
    y, m = map(int, ym.split("-"))
    return f"{ym}-{calendar.monthrange(y, m)[1]:02d}"


def parse_period(month: str = "", year: str = "") -> Period:
    """month=YYYY-MM wins over year=YYYY. Both empty → all time."""
    month = str(month or "").strip()
    year = str(year or "").strip()
    if month:
        if not _MONTH_RE.match(month):
            raise ValueError("month must be YYYY-MM")
        y = month[:4]
        return Period(
            kind="month", month=month, year=y,
            start=f"{month}-01", end=month_end(month),
            label=month,
        )
    if year:
        if not _YEAR_RE.match(year):
            raise ValueError("year must be YYYY")
        return Period(
            kind="year", year=year,
            start=f"{year}-01-01", end=f"{year}-12-31",
            label=year,
        )
    return Period(kind="all", label="All")


def this_month_period() -> Period:
    return parse_period(month=ist_month())


def this_year_period() -> Period:
    return parse_period(year=ist_year())


def ytd_period(year: str = "") -> Period:
    y = str(year or "").strip() or ist_year()
    p = parse_period(year=y)
    if y == ist_year():
        return Period(
            kind="year", year=y, start=p.start, end=ist_today(),
            label=f"{y} YTD",
        )
    return Period(
        kind="year", year=y, start=p.start, end=p.end,
        label=f"{y} YTD",
    )


def in_period(raw, period: Period) -> bool:
    if period.is_all:
        return True
    d = str(raw or "").strip()
    if len(d) < 7:
        return False
    if period.kind == "month":
        return d[:7] == period.month
    return d[:4] == period.year


def lead_register_date(lead: dict, status_filter: str = "") -> str:
    """Date the Lead Register uses for month / year filters.

    Status tab "All" (and blank) must use each lead's live currentStatus — the
    literal filter value "all" is not a status and used to fall through to
    createdDate, hiding Delivered / Booked files whose create month differs
    from delivery / booking / OEM bill month (OEM Billing uses soldDate).

    For the All tab, prefer soldDate so Lead Register This month lines up with
    OEM Billing This month. Explicit Delivered / Booked tabs keep their event
    date first, with soldDate as a fallback when the event date is missing.
    Enquiry statuses keep create/update month (ignore leftover soldDate).
    """
    row = lead or {}
    filt = (status_filter or "").strip().lower()
    if filt in ("", "all", "*"):
        st = (row.get("currentStatus") or "").strip().lower()
        prefer_sold = True
    else:
        st = filt
        prefer_sold = False

    sold = str(row.get("soldDate") or "").strip()
    delivered = str(
        row.get("deliveryDate")
        or row.get("closedDate")
        or ""
    ).strip()
    booked = str(row.get("bookingDate") or "").strip()
    created = str(row.get("createdDate") or row.get("lastUpdated") or "").strip()

    if "deliver" in st or "close won" in st:
        if prefer_sold:
            return sold or delivered or created
        return delivered or sold or created
    if "book" in st or "finance" in st:
        if prefer_sold:
            return sold or booked or created
        return booked or sold or created
    # New / Contacted / Follow-up / Lost — keep create/update month. Do not key
    # enquiry tabs off a leftover OEM bill date after cancel / revive.
    return created


def as_dict(period: Period) -> dict:
    return {
        "kind": period.kind,
        "month": period.month,
        "year": period.year,
        "start": period.start,
        "end": period.end,
        "label": period.label,
    }


def year_months(year: str) -> list:
    y = str(year or "").strip() or ist_year()
    return [f"{y}-{m:02d}" for m in range(1, 13)]


def focus_year(period: Period) -> str:
    return period.year or ist_year()
