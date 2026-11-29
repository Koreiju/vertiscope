"""223: an encoded payload in a text node is not drawn as markdown."""
from domvec import markdown as md

TOKEN = ("CFGcRr4KW3n5JzeMnSYmogKlGOHuA+1tB4EHobOXxXeCfk9i+W3YlMjOsXOGhoZSzASLbPAWeHUEQzH8zYmo"
         "kbKsUMcRc2rV8Algr8GNAKfhfMUh0whOtl97xCjqEQ9/WlpH0Qtv9YIC5Rjh7hC7tOKm")


def test_the_token_from_the_page_is_a_blob():
    assert md._is_encoded_blob(TOKEN)


def test_words_urls_and_short_ids_are_not():
    for s in ["Honey Harbour is a community in Ontario",
              "https://transcanadahighway.com/ontario/honey-harbour/?utm_source=abcdefghijklmnopqrstuvwxyz0123456789ABCDEFGHIJ",
              "Pneumonoultramicroscopicsilicovolcanoconiosis",
              "a1B2c3", "x" * 100]:
        assert not md._is_encoded_blob(s), s


def test_planted_arm_draws_it():
    md.PLANT_DRAW_BLOBS[0] = True
    try:
        assert not md._is_encoded_blob(TOKEN)
    finally:
        md.PLANT_DRAW_BLOBS[0] = False
