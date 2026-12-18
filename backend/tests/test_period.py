"""Month/year period parsing for MTD, YTD and any historic month."""
import os
import sys

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

import pytest

import period as periodmod


def test_empty_is_all_time():
    p = periodmod.parse_period("", "")
    assert p.kind == "all"
    assert p.is_all
    assert periodmod.in_period("2026-03-15", p)
    assert periodmod.in_period("", p)


def test_month_wins_over_year():
    p = periodmod.parse_period("2026-03", "2025")
    assert p.kind == "month"
    assert p.month == "2026-03"
    assert p.year == "2026"
    assert p.start == "2026-03-01"
    assert p.end == "2026-03-31"
    assert periodmod.in_period("2026-03-09", p)
    assert not periodmod.in_period("2026-02-28", p)
    assert not periodmod.in_period("2025-03-01", p)


def test_year_covers_all_months():
    p = periodmod.parse_period("", "2025")
    assert p.kind == "year"
    assert p.start == "2025-01-01"
    assert p.end == "2025-12-31"
    assert periodmod.in_period("2025-12-31", p)
    assert not periodmod.in_period("2026-01-01", p)


def test_bad_month_and_year_raise():
    with pytest.raises(ValueError, match="YYYY-MM"):
        periodmod.parse_period("2026-13", "")
    with pytest.raises(ValueError, match="YYYY"):
        periodmod.parse_period("", "26")


def test_february_end_on_leap_year():
    p = periodmod.parse_period("2024-02", "")
    assert p.end == "2024-02-29"


def test_lead_register_date_uses_event_date_for_status_tabs():
    delivered = {
        "createdDate": "2026-08-01",
        "deliveryDate": "2026-09-07",
        "currentStatus": "Delivered",
    }
    booked = {
        "createdDate": "2026-07-01",
        "bookingDate": "2026-09-02",
        "currentStatus": "Booked",
    }
    raw = {"lastUpdated": "2026-09-07T10:00:00", "currentStatus": "New"}
    assert periodmod.lead_register_date(delivered, "Delivered")[:7] == "2026-09"
    assert periodmod.lead_register_date(booked, "Booked")[:7] == "2026-09"
    assert periodmod.lead_register_date(raw, "")[:7] == "2026-09"


def test_lead_register_date_all_uses_live_status_not_literal_all():
    """Kamal bug: status=all + This month used createdDate and hid Delivered files."""
    kamal = {
        "createdDate": "2026-03-01",
        "deliveryDate": "2026-11-20",
        "soldDate": "2026-12-14",
        "currentStatus": "Delivered",
    }
    # Explicit Delivered tab keeps delivery month first.
    assert periodmod.lead_register_date(kamal, "Delivered")[:7] == "2026-11"
    # All tab prefers OEM bill month so it matches OEM Billing This month.
    assert periodmod.lead_register_date(kamal, "all")[:7] == "2026-12"
    assert periodmod.lead_register_date(kamal, "")[:7] == "2026-12"
    assert periodmod.lead_register_date(kamal, "ALL")[:7] == "2026-12"


def test_lead_register_date_all_booked_prefers_sold_date():
    """Epic cancel/rebill: Booked file with Dec OEM bill must show in Dec All."""
    epic = {
        "createdDate": "2026-08-10",
        "bookingDate": "2026-09-01",
        "soldDate": "2026-12-18",
        "currentStatus": "Booked",
    }
    assert periodmod.lead_register_date(epic, "all")[:7] == "2026-12"
    assert periodmod.lead_register_date(epic, "Booked")[:7] == "2026-09"


def test_lead_register_date_enquiry_ignores_stale_sold_date():
    """Follow-up / New must not jump to an old OEM bill month after cancel."""
    revived = {
        "createdDate": "2026-12-01",
        "soldDate": "2026-08-15",
        "currentStatus": "New",
    }
    assert periodmod.lead_register_date(revived, "all")[:7] == "2026-12"
    assert periodmod.lead_register_date(revived, "New")[:7] == "2026-12"


def test_lead_register_all_tab_same_month_delivery_and_sold():
    """When delivery and sold share the month, All still lands on that month."""
    delivered = {
        "createdDate": "2026-09-07",
        "bookingDate": "2026-12-14",
        "deliveryDate": "2026-12-14",
        "currentStatus": "Delivered",
    }
    booked = {
        "createdDate": "2026-10-25",
        "bookingDate": "2026-12-18",
        "soldDate": "2026-12-18",
        "currentStatus": "Booked",
    }
    assert periodmod.lead_register_date(delivered, "all")[:7] == "2026-12"
    assert periodmod.lead_register_date(booked, "all")[:7] == "2026-12"
    sold_only = {
        "createdDate": "2026-01-01",
        "soldDate": "2026-12-14",
        "currentStatus": "Delivered",
    }
    assert periodmod.lead_register_date(sold_only, "all")[:7] == "2026-12"


def test_year_months_are_twelve():
    months = periodmod.year_months("2026")
    assert months[0] == "2026-01"
    assert months[-1] == "2026-12"
    assert len(months) == 12
