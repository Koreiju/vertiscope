"""322: what a page says about a press; planted: a button whose words and markup tell nothing, and one whose target is not there."""
from lxml import html

from domvec.analytics.mystery_buttons import pressed


def test_each_press_falls_in_its_group():
    doc = html.fromstring("""<html><body><form action="/s"><button>Zorb</button></form><button type="button" aria-controls="m">Fizz</button><div id="m"></div>
        <button type="button">Close</button><button type="button">Hot chocolate</button><button type="button" aria-controls="gone">Wibble</button>
        <button type="button"><svg></svg></button><a href="/x">A page</a><a href="#m">Jump</a><a href="#">Blorp</a></body></html>""")
    count, unknown = pressed(doc)
    assert count == {"stated": 2, "words": 1, "mystery": 4}
    assert unknown == ["Hot chocolate", "Wibble", "", "Blorp"]
