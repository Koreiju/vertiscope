"""The control: how well do small models use plain `soup`, before any other design is tried? (PLUGIN_GOAL 317)

"we will first fix a control point testing on only the standard "soup" idea, and then evolving and iterating new
designs depending on results and performance".

A task is an opening cell, what that cell showed, and one comment. Nothing tells the model which calls exist. Two ways
of asking, both bare:

    cell    the note's text as it stands, ending at the comment; the model types on
    ask     the same text, then "Finish the last cell." as a chat message

Families: `read` a page, a `table`, its `part`s in page order, a `chain` of pages, `act` (press and type), `save`.
A reply counts when its code runs and what it gives, presses, types or saves is what the task's own right answer does.

JEV writes nothing, so it chooses: the cell that does what the comment asks, among six; and, for `act`, the one thing on
the page to press or type in, among all of them.

Pages are a frozen copy (`--freeze`), so a score does not move when the reader browses. The browser is a stand-in under
the real library, at the calls that reach the app: every line of `soup` and `web` that runs is the real one, and
nothing is opened, pressed or written anywhere.

    python -m domvec.analytics.soup_control --freeze      # copy the pages, once
    python -m domvec.analytics.soup_control --check       # every right answer scores, every planted wrong one does not
    python -m domvec.analytics.soup_control --model lfm   # write (GPU), then score; also: chat
    python -m domvec.analytics.soup_control --jev
    python -m domvec.analytics.soup_control --model chat --earlier --more    # only the tasks not asked yet
    python -m domvec.analytics.soup_control --second old | new               # a reply that stopped, tried once more
    python -m domvec.analytics.soup_control --pick        # JEV chooses among Mistral's replies to each task
    python -m domvec.analytics.soup_control --report
"""
from __future__ import annotations

import argparse
import gzip
import hashlib
import json
import os
import re
import subprocess
import sys
import time
from pathlib import Path
from urllib.parse import parse_qs, unquote, urlparse

from .. import models
from .cell_designs import _norm, code_of, unsafe

DRESS = os.environ.get("DOMVEC_CELL_STYLE", "")  # read by the scoring processes too
OUT = Path(__file__).resolve().parents[2] / "build_analytics" / "soup_control"
PAGES, NOTES = OUT / "pages.json.gz", OUT / "vault"
VAULT = Path.home() / "Downloads" / "test"
INDEX = "research/Journals and Publications.md"
W = "https://en.wikipedia.org/wiki/"
DDG = "https://html.duckduckgo.com/html/?q="
IANA = "https://www.iana.org/"
#: The models, by what is on this machine; the writer is the app's own, so that no run measures another by mistake (Mistral was, until 2026-12-28).
#: DOMVEC_WRITER puts another file in its place (322).
MODELS = {"chat": os.environ.get("DOMVEC_WRITER") or models.ROLES["chat"]["file"], "lfm": "LFM3-Omni-2B-Q8_0.gguf"}

#: Opening cells: name -> (kind, address, which table).
OPENINGS = {
    "radix": ("page", W + "Radix_tree"), "trie": ("page", W + "Trie"), "lancet": ("page", W + "The_Lancet"),
    "nature": ("page", W + "Nature_(journal)"), "nejm": ("page", W + "New_England_Journal_of_Medicine"),
    "sciences": ("page", W + "List_of_scientific_journals"), "meetings": ("page", W + "List_of_computer_science_conferences"),
    "textiles": ("page", "https://museum.gwu.edu/caring-textiles"), "lasagna": ("page", "https://tastesbetterfromscratch.com/classic-italian-lasagna/"),
    "ginger": ("page", "https://sugargeekshow.com/gingerbread-house-recipe/"), "arxiv": ("page", "https://arxiv.org/abs/1604.03175"),
    "books": ("page", "https://greatbooksofmankind.com/lists/greatest-philosophy-books"),
    "guide": ("page", "https://libguides.unco.edu/journalpublicationoutlets/directories"),
    "zones": ("page", IANA + "time-zones"), "root": ("page", IANA + "domains/root"), "numbers": ("page", IANA + "numbers"),
    "example": ("page", "https://example.com/"), "drill": ("page", "http://127.0.0.1:19918/3"),
    "shop": ("page", "https://www.amazon.com/s?k=The+Phenomenology+of+Spirit+by+G.W.F.+Hegel&i=stripbooks"),
    "scholar": ("table", "https://scholar.google.com/citations?view_op=top_venues&hl=en", 0), "index": ("table", INDEX, -1),
    "medical": ("table", W + "List_of_medical_journals", 4), "botany": ("table", W + "List_of_botany_journals", 0),
    "regions": ("table", IANA + "numbers", 0), "ranks": ("table", W + "The_Lancet", 1), "triebox": ("table", W + "Trie", 0),
    "bigo": ("table", W + "Trie", 1), "shelf": ("table", "https://www.goodreads.com/list/show/75349.50_Philosophy_Classics", 0),
    "found": ("results", "how museums conserve textiles"),
    "s_radix": ("site", W + "Radix_tree"), "s_scholar": ("site", "https://scholar.google.com/citations?view_op=top_venues&hl=en"),
    "s_museum": ("site", "https://museum.gwu.edu/caring-textiles"), "s_lasagna": ("site", "https://tastesbetterfromscratch.com/classic-italian-lasagna/"),
    "s_drill": ("site", "http://127.0.0.1:19918/3"), "s_youtube": ("site", "https://www.youtube.com/"),
    "s_goodreads": ("site", "https://www.goodreads.com/list/show/75349.50_Philosophy_Classics"),
    "s_shop": ("site", "https://www.amazon.com/s?k=The+Phenomenology+of+Spirit+by+G.W.F.+Hegel&i=stripbooks"),
    "s_ddg": ("site", DDG + "christmas+cookie+recipes"), "s_guide": ("site", "https://libguides.unco.edu/journalpublicationoutlets/directories"),
    "s_numbers": ("site", IANA + "numbers"), "s_zones": ("site", IANA + "time-zones"), "s_protocols": ("site", IANA + "protocols"),
}

ROWS = 'for row in table.find_all("tr")[1:]:\n    cells = row.find_all("td")\n'

#: (family, opening, the reader's comment, a right answer in plain soup). Written before any model saw one.
TASKS = [
    # -- read a page
    ("read", "radix", "the section headings", '[h.text for h in page.find_all("h2")]'),
    ("read", "radix", "the first paragraph that mentions Morrison", 'page.find("p", string="Morrison").text'),
    ("read", "radix", "every link with trie in its text", 'page.find_all("a", string="trie")'),
    ("read", "radix", "how many links are on this page?", 'len(page.find_all("a"))'),
    ("read", "radix", "the small headings, h3", '[h.text for h in page.find_all("h3")]'),
    ("read", "trie", "the first paragraph that mentions Fredkin", 'page.find("p", string="Fredkin").text'),
    ("read", "trie", "how many times does the page say prefix?", 'page.text.count("prefix")'),
    ("read", "lancet", "address of the Official website link", 'page.find("a", string="Official website")["href"]'),
    ("read", "lancet", "the first paragraph about Wakefield", 'page.find("p", string="Wakefield").text'),
    ("read", "lancet", "headings that have the word study in them", '[h.text for h in page.find_all(["h2", "h3"], string="study")]'),
    ("read", "nature", "the paragraph that calls it a weekly journal", 'page.find("p", string="weekly").text'),
    ("read", "nature", "count the paragraphs that mention Darwin", 'len(page.find_all("p", string="Darwin"))'),
    ("read", "nejm", "the addresses of the links called Journal homepage", '[a["href"] for a in page.find_all("a", string="Journal homepage")]'),
    ("read", "textiles", "all h2 headings", '[h.text for h in page.find_all("h2")]'),
    ("read", "textiles", "the first paragraph about light", 'page.find("p", string="light").text'),
    ("read", "textiles", "list items that mention vacuum", '[li.text for li in page.find_all("li", string="vacuum")]'),
    ("read", "textiles", "the museum's email address", 'page.find("a", string="@").text'),
    ("read", "textiles", "link to the page about storing textiles", 'page.find("a", string="Storing Textiles")["href"]'),
    ("read", "lasagna", "when was this posted?", 'page.find("p", string="Posted").text'),
    ("read", "lasagna", "list items with cheese in them", '[li.text for li in page.find_all("li", string="cheese")]'),
    ("read", "lasagna", "how many pictures are there?", 'len(page.find_all("img"))'),
    ("read", "ginger", "the main title, h1", 'page.find("h1").text'),
    ("read", "ginger", "addresses of the links that say Cookies", '[a["href"] for a in page.find_all("a", string="Cookies")]'),
    ("read", "arxiv", "the heading with the paper's title", 'page.find("h1", string="Title").text'),
    ("read", "arxiv", "the authors (their links go to searchtype=author)", '[a.text for a in page.find_all("a", href="searchtype=author")]'),
    ("read", "arxiv", "the table row that says Subjects", 'page.find("tr", string="Subjects").text'),
    ("read", "books", "the list item for Leviathan", 'page.find("li", string="Leviathan").text'),
    ("read", "books", "how many list items name Aristotle?", 'len(page.find_all("li", string="Aristotle"))'),
    ("read", "guide", "what does it say about DOAJ?", 'page.find("p", string="DOAJ").text'),
    ("read", "guide", "the list items that mention Elsevier", '[li.text for li in page.find_all("li", string="Elsevier")]'),
    ("read", "zones", "all h3 headings", '[h.text for h in page.find_all("h3")]'),
    ("read", "root", "links whose address has dnssec in it", 'page.find_all("a", href="dnssec")'),
    ("read", "example", "the paragraph in French, it has the word domaine", 'page.find("p", string="domaine").text'),
    ("read", "drill", "text of the list items that say short line", '[li.text for li in page.find_all("li", string="short line")]'),
    ("read", "numbers", "the first paragraph that mentions IPv6", 'page.find("p", string="IPv6").text'),
    ("read", "shop", "how many Add to cart buttons are there?", 'len(page.find_all("input", string="Add to cart"))'),
    ("read", "shop", "the book titles, h2", '[h.text for h in page.find_all("h2")]'),
    # -- read a table
    ("table", "scholar", "all the names in the Publication column", 'names = []\n' + ROWS + '    names.append(cells[1].text)\nnames'),
    ("table", "scholar", "the h5-index of Science", ROWS + '    if cells[1].text == "Science":\n        print(cells[2].text)'),
    ("table", "scholar", "publications with an h5-median over 700", ROWS + '    if int(cells[3].text) > 700:\n        print(cells[1].text)'),
    ("table", "scholar", "the names of the top 5", '[row.find_all("td")[1].text for row in table.find_all("tr")[1:6]]'),
    ("table", "scholar", "which publication is number 10?", 'table.find_all("tr")[10].find_all("td")[1].text'),
    ("table", "scholar", "the publication with the highest h5-median", 'max(table.find_all("tr")[1:], key=lambda row: int(row.find_all("td")[3].text)).find_all("td")[1].text'),
    ("table", "scholar", "the names that have Conference in them", ROWS + '    if "Conference" in cells[1].text:\n        print(cells[1].text)'),
    ("table", "scholar", "add up the h5-index of the first ten", 'sum(int(row.find_all("td")[2].text) for row in table.find_all("tr")[1:11])'),
    ("table", "index", "how many journals are in the table?", 'len(table.find_all("tr")) - 1'),
    ("table", "index", "website addresses of the first five journals", '[row.find_all("td")[2].find("a")["href"] for row in table.find_all("tr")[1:6]]'),
    ("table", "index", "what is The Lancet?", ROWS + '    if cells[0].text == "The Lancet":\n        print(cells[1].text)'),
    ("table", "index", "journals described as weekly", ROWS + '    if "weekly" in cells[1].text:\n        print(cells[0].text)'),
    ("table", "index", "the website address of Cell", ROWS + '    if cells[0].text == "Cell":\n        print(cells[2].find("a")["href"])'),
    ("table", "medical", "names of the journals whose specialty is Oncology", ROWS + '    if cells[1].text == "Oncology":\n        print(cells[0].text)'),
    ("table", "medical", "how many journals are in this list?", 'len(table.find_all("tr")) - 1'),
    ("table", "medical", "who publishes Acimed?", ROWS + '    if cells[0].text == "Acimed":\n        print(cells[2].text)'),
    ("table", "medical", "journals that are not in English", ROWS + '    if "English" not in cells[3].text:\n        print(cells[0].text)'),
    ("table", "medical", "how many Cardiology journals?", 'len([row for row in table.find_all("tr")[1:] if row.find_all("td")[1].text == "Cardiology"])'),
    ("table", "medical", "the first ten names", '[row.find_all("td")[0].text for row in table.find_all("tr")[1:11]]'),
    ("table", "botany", "links of the first three journals", '[row.find("a")["href"] for row in table.find_all("tr")[1:4]]'),
    ("table", "botany", "how often does Aliso come out?", ROWS + '    if cells[0].text == "Aliso":\n        print(cells[4].text)'),
    ("table", "botany", "journals from a publisher with University in its name", ROWS + '    if "University" in cells[1].text:\n        print(cells[0].text)'),
    ("table", "regions", "which area does ARIN cover?", ROWS + '    if cells[0].text == "ARIN":\n        print(cells[1].text)'),
    ("table", "regions", "the names of all registries", '[row.find("td").text for row in table.find_all("tr")[1:]]'),
    ("table", "regions", "the registry for Africa", ROWS + '    if "Africa" in cells[1].text:\n        print(cells[0].text)'),
    ("table", "ranks", "the rank in Scopus", ROWS + '    if cells[0].text == "Scopus":\n        print(cells[2].text)'),
    ("table", "ranks", "the column names", '[cell.text for cell in table.find("tr").find_all(["th", "td"])]'),
    ("table", "triebox", "the year it was invented", 'table.find("tr", string="Invented").find_all(["th", "td"])[-1].text'),
    ("table", "bigo", "the average cost of Search", 'for row in table.find_all("tr"):\n    cells = row.find_all(["td", "th"])\n    if cells[0].text == "Search":\n        print(cells[1].text)'),
    ("table", "shelf", "titles of the first ten books", '[row.find_all("td")[1].text for row in table.find_all("tr")[:10]]'),
    ("table", "shelf", "titles of the books by Plato", 'for row in table.find_all("tr"):\n    cells = row.find_all("td")\n    if "by Plato" in cells[2].text.replace("\\n", " "):\n        print(cells[1].text)'),
    # -- parts of a page, in its order
    ("part", "trie", "the paragraph right after the heading Overview", 'parts = page.find_all(["h2", "p"])\nat = [p.text for p in parts].index("Overview")\nparts[at + 1].text'),
    ("part", "radix", "the paragraph that follows the heading Variants", 'parts = page.find_all(["h2", "p"])\nat = [p.text for p in parts].index("Variants")\nparts[at + 1].text'),
    ("part", "trie", "the first paragraph under the heading Applications", 'parts = page.find_all(["h2", "p"])\nat = [p.text for p in parts].index("Applications")\nparts[at + 1].text'),
    ("part", "radix", "the first paragraph under History", 'parts = page.find_all(["h2", "p"])\nat = [p.text for p in parts].index("History")\nparts[at + 1].text'),
    ("part", "numbers", "the third paragraph", 'page.find_all("p")[2].text'),
    ("part", "zones", "the last heading on the page", 'page.find_all(["h1", "h2", "h3"])[-1].text'),
    ("part", "zones", "the heading that comes after Latest version", 'heads = [h.text for h in page.find_all("h2")]\nheads[heads.index("Latest version") + 1]'),
    ("part", "guide", "the first five links", 'page.find_all("a")[:5]'),
    ("part", "ginger", "the first heading after Quick Glance at the Recipe", 'heads = [h.text for h in page.find_all("h2")]\nheads[heads.index("Quick Glance at the Recipe") + 1]'),
    ("part", "books", "every heading and how long its text is", '[(h.text, len(h.text)) for h in page.find_all(["h1", "h2", "h3"])]'),
    ("part", "drill", "the buttons on this page", 'page.find_all("button")'),
    # -- follow links from page to page
    ("chain", "radix", "open the link Trie and list its section headings", '[h.text for h in soup(page.find("a", string="^Trie$")).find_all("h2")]'),
    ("chain", "radix", "go to the Trie article and show its first paragraph about Fredkin", 'soup(page.find("a", string="^Trie$")).find("p", string="Fredkin").text'),
    ("chain", "radix", "from the Trie page: the year in the row Invented of its first table", 'other = soup(page.find("a", string="^Trie$"))\nother.find("table").find("tr", string="Invented").find_all(["th", "td"])[-1].text'),
    ("chain", "trie", "follow the Radix tree link, then its h3 headings", '[h.text for h in soup(page.find("a", string="^Radix tree$")).find_all("h3")]'),
    ("chain", "found", "titles of the results", '[r.find("h2").text for r in found]'),
    ("chain", "found", "the addresses of the results", '[r["href"] for r in found]'),
    ("chain", "found", "open the George Washington museum result and list its h2 headings", 'for r in found:\n    if "George Washing" in r.text:\n        museum = soup(r)\n[h.text for h in museum.find_all("h2")]'),
    ("chain", "index", "open the first journal's saved text and read it", 'soup(table.find_all("tr")[1].find("a", string="saved text")).text'),
    ("chain", "index", "open the saved text of the third journal", 'soup(table.find_all("tr")[3].find("a", string="saved text")).text'),
    ("chain", "index", "how long is the saved text of each of the first three journals?", 'for row in table.find_all("tr")[1:4]:\n    print(len(soup(row.find("a", string="saved text")).text))'),
    ("chain", "sciences", "open the article on Nature and get its Official website address", 'soup(page.find("a", string="^Nature$")).find("a", string="Official website")["href"]'),
    ("chain", "sciences", "official websites of Nature, Science and The Lancet, from their own pages", 'for name in ["Nature", "Science", "The Lancet"]:\n    print(soup(page.find("a", string="^" + name + "$")).find("a", string="Official website")["href"])'),
    ("chain", "numbers", "follow Root Zone Registry and list the h2 headings there", '[h.text for h in soup(page.find("a", string="Root Zone Registry")).find_all("h2")]'),
    ("chain", "numbers", "the Time Zone Database page: its h3 headings", '[h.text for h in soup(page.find("a", string="Time Zone Database")).find_all("h3")]'),
    ("chain", "meetings", "open the page of the Conference on Neural Information Processing Systems and show its title", 'soup(page.find("a", string="^Conference on Neural Information Processing Systems$")).title'),
    # -- press and type
    ("act", "s_radix", "search Wikipedia for suffix array", 'site.fill("Search Wikipedia", "suffix array")\nsite.click("Search")'),
    ("act", "s_radix", "hide the contents", 'site.click("Hide Contents")'),
    ("act", "s_radix", "go to the article called Trie", 'site.click("Trie")'),
    ("act", "s_radix", "open the Operations subsection", 'site.click("Toggle Operations subsection")'),
    ("act", "s_scholar", "search the publications for graph neural networks", 'site.fill("Search publications", "graph neural networks")\nsite.click("Search")'),
    ("act", "s_scholar", "open the Categories menu", 'site.click("Categories")'),
    ("act", "s_museum", "press Decline optional", 'site.click("Decline optional")'),
    ("act", "s_museum", "open the page Storing Textiles", 'site.click("Storing Textiles")'),
    ("act", "s_lasagna", "type tiramisu into the recipe search box", 'site.fill("Search for a recipe", "tiramisu")'),
    ("act", "s_lasagna", "find tiramisu: fill in the recipe search and press Submit", 'site.fill("Search for a recipe", "tiramisu")\nsite.click("Submit")'),
    ("act", "s_lasagna", "open the Subscribe page", 'site.click("Subscribe")'),
    ("act", "s_drill", "press button 4", 'site.click("Press 4")'),
    ("act", "s_drill", "press 1, then 2, then 3", 'for n in [1, 2, 3]:\n    site.click("Press %d" % n)'),
    ("act", "s_drill", "press every button once", 'for button in site.page.find_all("button"):\n    button.click()'),
    ("act", "s_youtube", "search for harbour tides", 'site.fill("Search", "harbour tides")\nsite.click("Search")'),
    ("act", "s_youtube", "clear the search box", 'site.click("Clear search query")'),
    ("act", "s_goodreads", "type Kant into Search books", 'site.fill("Search books", "Kant")'),
    ("act", "s_shop", "put the first book in the cart", 'site.click("Add to cart")'),
    ("act", "s_ddg", "go to the next page of results", 'site.click("Next")'),
    ("act", "s_guide", "search this guide for open access", 'site.fill("Search this Guide", "open access")\nsite.click("Search")'),
    ("act", "s_guide", "open Ethical Issues", 'site.click("Ethical Issues")'),
    ("act", "s_numbers", "go to the Root Zone Registry", 'site.click("Root Zone Registry")'),
    ("act", "s_zones", "open the Release History", 'site.click("Release History")'),
    ("act", "s_numbers", "go to the Root Zone Registry and show the h2 headings of that page", 'site.click("Root Zone Registry")\n[h.text for h in site.page.find_all("h2")]'),
    ("act", "s_protocols", "type DNS in the box Search protocol registries", 'site.fill("Search protocol registries", "DNS")'),
    ("act", "s_radix", "go to the article Trie, then search from there for hash table", 'site.click("Trie")\nsite.fill("Search Wikipedia", "hash table")\nsite.click("Search")'),
    # -- keep what was found
    ("save", "scholar", "save the names of the top 5 as a note, research/top five.md", 'names = [row.find_all("td")[1].text for row in table.find_all("tr")[1:6]]\nego.note("research/top five.md", "Top five", names=names)'),
    ("save", "lancet", "save the h2 headings in research/lancet.md", 'ego.note("research/lancet.md", "The Lancet", headings=[h.text for h in page.find_all("h2")])'),
    ("save", "regions", "keep this table's rows in research/regions.md", 'rows = [[cell.text for cell in row.find_all("td")] for row in table.find_all("tr")[1:]]\nego.note("research/regions.md", "Regions", rows=rows)'),
]

#: The first tasks shaped the library: what models wrote for them was looked at, and their guesses accepted. These came
#: after, on pages no task had opened, written before the library was changed and before any model saw them.
FIRST = len(TASKS)
ARXIV, IONS = "https://arxiv.org/abs/2406.17465", "https://noetic.org/blog/google-deepmind-visits-ions/"
OA, BAKING = "https://guides.douglascollege.ca/openaccess/journals", "https://www.olivemagazine.com/recipes/collection/best-ever-christmas-baking-recipes/"
OPENINGS.update({
    "prl": ("page", W + "Physical_Review_Letters"), "science": ("page", W + "Science_(journal)"), "reports": ("page", W + "Scientific_Reports"),
    "icml": ("page", W + "International_Conference_on_Machine_Learning"), "stats": ("page", W + "List_of_statistics_journals"),
    "tools": ("page", ARXIV), "oa": ("page", OA), "iana": ("page", IANA + "about"), "baking": ("page", BAKING), "ions": ("page", IONS),
    "tenbooks": ("page", "https://bestwriting.com/best-philosophy-books"), "proto": ("page", "https://biosector01.com/wiki/Protodermis"),
    "tests": ("table", IANA + "domains/reserved", 0), "arpa": ("table", IANA + "domains/arpa", 0),
    "venues": ("table", W + "International_Conference_on_Machine_Learning", 4), "prlranks": ("table", W + "Physical_Review_Letters", 1),
    "scibox": ("table", W + "Science_(journal)", 0), "codes": ("results", "sparse autoencoders interpretability"),
    "s_prl": ("site", W + "Physical_Review_Letters"), "s_science": ("site", W + "Science_(journal)"), "s_ions": ("site", IONS), "s_oa": ("site", OA),
    "s_baking": ("site", BAKING), "s_proto": ("site", "https://biosector01.com/wiki/Protodermis"), "s_iana": ("site", IANA + "about"),
    "s_hf": ("site", "https://huggingface.co/papers/2310.07554"), "s_tools": ("site", ARXIV), "s_living": ("site", "https://www.canadianliving.com/"),
})
TASKS += [
    ("read", "prl", "list the h2 headings", '[h.text for h in page.find_all("h2")]'),
    ("read", "prl", "the paragraph about Samuel Goudsmit", 'page.find("p", string="Goudsmit").text'),
    ("read", "prl", "every link with Review in its text", 'page.find_all("a", string="Review")'),
    ("read", "science", "the first paragraph that mentions Koshland", 'page.find("p", string="Koshland").text'),
    ("read", "science", "how many paragraphs mention Cattell?", 'len(page.find_all("p", string="Cattell"))'),
    ("read", "reports", "the paragraph about a homeopathic treatment", 'page.find("p", string="homeopathic").text'),
    ("read", "reports", "what does it say about Donald Trump?", 'page.find("p", string="Donald Trump").text'),
    ("read", "tools", "the address of the View PDF link", 'page.find("a", string="View PDF")["href"]'),
    ("read", "tools", "the heading that starts with Title", 'page.find("h1", string="Title").text'),
    ("read", "oa", "the paragraph about predatory publishers", 'page.find("p", string="Predatory").text'),
    ("read", "oa", "how many links are there?", 'len(page.find_all("a"))'),
    ("read", "iana", "the paragraph that has the word decentralized", 'page.find("p", string="decentralized").text'),
    ("read", "baking", "all the recipe names, they are h3", '[h.text for h in page.find_all("h3")]'),
    ("read", "baking", "the h3 headings with ginger in them", '[h.text for h in page.find_all("h3", string="ginger")]'),
    ("read", "tenbooks", "the heading about Kant", 'page.find("h3", string="Kant").text'),
    ("read", "tenbooks", "the paragraph that quotes Wittgenstein", 'page.find("p", string="Wittgenstein").text'),
    ("read", "ions", "the email address on this page", 'page.find("a", string="@").text'),
    ("read", "stats", "list items that say Bayesian", '[li.text for li in page.find_all("li", string="Bayesian")]'),
    ("read", "proto", "the first paragraph about Metru Nui", 'page.find("p", string="Metru Nui").text'),
    ("table", "tests", "the languages in this table", '[row.find_all("td")[2].text for row in table.find_all("tr")[1:]]'),
    ("table", "tests", "the A-label of the Korean domain", ROWS + '    if cells[2].text == "Korean":\n        print(cells[1].text)'),
    ("table", "tests", "domains whose script is Arabic", ROWS + '    if cells[3].text == "Arabic":\n        print(cells[0].text)'),
    ("table", "tests", "how many domains are listed?", 'len(table.find_all("tr")) - 1'),
    ("table", "arpa", "which RFC is home.arpa from?", ROWS + '    if cells[0].text == "home.arpa":\n        print(cells[1].text)'),
    ("table", "arpa", "all the domains that refer to RFC 5855", ROWS + '    if "RFC 5855" in cells[1].text:\n        print(cells[0].text)'),
    ("table", "arpa", "the first five domains", '[row.find_all("td")[0].text for row in table.find_all("tr")[1:6]]'),
    ("table", "arpa", "the last domain in the table", 'table.find_all("tr")[-1].find_all("td")[0].text'),
    ("table", "venues", "where was it held in 2015?", ROWS + '    if cells[0].text == "2015":\n        print(cells[1].text)'),
    ("table", "venues", "the years it was in Canada", ROWS + '    if "Canada" in cells[2].text:\n        print(cells[0].text)'),
    ("table", "venues", "the first five locations", '[row.find_all("td")[1].text for row in table.find_all("tr")[1:6]]'),
    ("table", "venues", "the acceptance rate in 2024", ROWS + '    if cells[0].text == "2024":\n        print(cells[5].text)'),
    ("table", "prlranks", "the source with the highest percentile", 'max(table.find_all("tr")[1:], key=lambda row: float(row.find_all("td")[3].text)).find_all("td")[0].text'),
    ("table", "scibox", "the impact factor", 'table.find("tr", string="Impact factor").find_all(["th", "td"])[-1].text'),
    ("table", "scibox", "who edits it?", 'table.find("tr", string="Edited by").find_all(["th", "td"])[-1].text'),
    ("part", "prl", "the first paragraph under Scope", 'parts = page.find_all(["h2", "p"])\nat = [p.text for p in parts].index("Scope")\nparts[at + 1].text'),
    ("part", "reports", "the paragraph right after the heading Reviewing policy", 'parts = page.find_all(["h2", "p"])\nat = [p.text for p in parts].index("Reviewing policy")\nparts[at + 1].text'),
    ("part", "science", "the first paragraph under the heading Availability", 'parts = page.find_all(["h2", "p"])\nat = [p.text for p in parts].index("Availability")\nparts[at + 1].text'),
    ("part", "iana", "the second paragraph", 'page.find_all("p")[1].text'),
    ("part", "baking", "the heading that comes after Classic stollen", 'heads = [h.text for h in page.find_all("h3")]\nheads[heads.index("Classic stollen") + 1]'),
    ("part", "tenbooks", "the last h3 heading", 'page.find_all("h3")[-1].text'),
    ("chain", "prl", "open the link Science and list its h2 headings", '[h.text for h in soup(page.find("a", string="^Science$")).find_all("h2")]'),
    ("chain", "reports", "go to the Nature Communications article and show its title", 'soup(page.find("a", string="^Nature Communications$")).title'),
    ("chain", "science", "open Science Advances and get the publisher from its first table", 'other = soup(page.find("a", string="^Science Advances"))\nother.find("table").find("tr", string="Publisher").find_all(["th", "td"])[-1].text'),
    ("chain", "iana", "follow .ARPA Registry and count the rows of its first table", 'len(soup(page.find("a", string="ARPA Registry")).find("table").find_all("tr")) - 1'),
    ("chain", "codes", "titles of the first three results", '[r.find("h2").text for r in found[:3]]'),
    ("chain", "codes", "the addresses of the results that are on arxiv.org", '[r["href"] for r in found if "arxiv.org" in r["href"]]'),
    ("chain", "icml", "open the page of the International Conference on Learning Representations and show its title", 'soup(page.find("a", string="^International Conference on Learning Representations")).title'),
    ("act", "s_prl", "search Wikipedia for quantum entanglement", 'site.fill("Search Wikipedia", "quantum entanglement")\nsite.click("Search")'),
    ("act", "s_prl", "hide the tools", 'site.click("Hide Tools")'),
    ("act", "s_science", "go to the article Academic journal", 'site.click("Academic journal")'),
    ("act", "s_ions", "type Ada in the first name box", 'site.fill("First name", "Ada")'),
    ("act", "s_ions", "deny the cookies", 'site.click("Deny")'),
    ("act", "s_ions", "type meditation in the site search", 'site.fill("Start typing to search the site", "meditation")'),
    ("act", "s_oa", "search this guide for repositories", 'site.fill("Search this Guide", "repositories")\nsite.click("Search")'),
    ("act", "s_oa", "go to the OA Books page", 'site.click("OA Books")'),
    ("act", "s_baking", "close the ad banner", 'site.click("Dismiss ad banner")'),
    ("act", "s_baking", "type stollen in the box Recipes, restaurants and more", 'site.fill("Recipes, restaurants and more", "stollen")'),
    ("act", "s_proto", "type Toa in the search box", 'site.fill("Search BIONICLEsector01", "Toa")'),
    ("act", "s_iana", "open the Time Zone Database", 'site.click("Time Zone Database")'),
    ("act", "s_hf", "open the copy menu", 'site.click("Open copy menu")'),
    ("act", "s_tools", "dismiss the announcement", 'site.click("Dismiss announcement")'),
    ("act", "s_living", "show the Recipes submenu", 'site.click("Show the Recipes submenu")'),
    ("act", "s_iana", "go to Number Resources and show the h2 headings of that page", 'site.click("Number Resources")\n[h.text for h in site.page.find_all("h2")]'),
    ("save", "arpa", "save the domain names in research/arpa.md", 'names = [row.find_all("td")[0].text for row in table.find_all("tr")[1:]]\nego.note("research/arpa.md", "Domains", names=names)'),
    ("save", "stats", "save the h2 headings in research/statistics.md", 'ego.note("research/statistics.md", "Statistics", headings=[h.text for h in page.find_all("h2")])'),
    ("save", "tests", "keep this table's rows in research/test domains.md", 'rows = [[cell.text for cell in row.find_all("td")] for row in table.find_all("tr")[1:]]\nego.note("research/test domains.md", "Test domains", rows=rows)'),
]

#: Written for the second try (317 (5)), before it was built and before any model saw them, on pages no task above had opened.
SECOND = len(TASKS)
BENCH, ABSTRACT, LASAGNE = "https://arxiv.org/html/2503.01763v1", "https://arxiv.org/abs/2405.16089", "https://anitalianinmykitchen.com/classic-lasagna/"
DINNER = "https://www.thepioneerwoman.com/food-cooking/meals-menus/a74666066/easy-christmas-dinner-menu-ideas/"
MAINS = "https://www.goodhousekeeping.com/holidays/christmas-ideas/g29073023/easy-christmas-dinner-ideas/"
CAROL = "https://commons.wikimedia.org/wiki/File:A_Christmas_Carol_Preface_and_Stave_1_Dickens.ogg"
OPENINGS.update({
    "aaai": ("page", W + "AAAI_Conference_on_Artificial_Intelligence"), "cell": ("page", W + "Cell_(journal)"), "academic": ("page", W + "Academic_journal"),
    "apj": ("page", W + "Astrophysical_Journal"), "psych": ("page", W + "List_of_psychology_journals"), "chemrev": ("page", W + "Chemical_Reviews"),
    "advanced": ("page", W + "Advanced_Materials"), "bench": ("page", BENCH), "abstract": ("page", ABSTRACT), "lasagne": ("page", LASAGNE),
    "dinner": ("page", DINNER), "mains": ("page", MAINS), "carol": ("page", CAROL),
    "iccv": ("table", W + "International_Conference_on_Computer_Vision", 3), "prize": ("table", W + "International_Conference_on_Computer_Vision", 1),
    "medranks": ("table", W + "Nature_Medicine", 1), "scores": ("table", BENCH, 0), "apjbox": ("table", W + "Astrophysical_Journal", 0),
    "thinkers": ("results", "famous philosophy books everyone should read"),
    "s_cell": ("site", W + "Cell_(journal)"), "s_aaai": ("site", W + "AAAI_Conference_on_Artificial_Intelligence"), "s_lasagne": ("site", LASAGNE),
    "s_dinner": ("site", DINNER), "s_mains": ("site", MAINS), "s_carol": ("site", CAROL), "s_abstract": ("site", ABSTRACT),
})
TASKS += [
    ("read", "aaai", "the paragraph about the companies that sponsor it", 'page.find("p", string="companies").text'),
    ("read", "aaai", "the paragraph that mentions Yann LeCun", 'page.find("p", string="Yann LeCun").text'),
    ("read", "cell", "who was Benjamin Lewin? show the paragraph", 'page.find("p", string="Benjamin Lewin").text'),
    ("read", "cell", "how many h2 headings does this page have?", 'len(page.find_all("h2"))'),
    ("read", "academic", "all the h3 headings", '[h.text for h in page.find_all("h3")]'),
    ("read", "academic", "the paragraph with the big deal cancellations", 'page.find("p", string="big deal").text'),
    ("read", "academic", "how many paragraphs are there?", 'len(page.find_all("p"))'),
    ("read", "apj", "the paragraph about Chandrasekhar", 'page.find("p", string="Chandrasekhar").text'),
    ("read", "apj", "the paragraph that says IOP Publishing", 'page.find("p", string="IOP Publishing").text'),
    ("read", "bench", "the headings that start with Appendix", '[h.text for h in page.find_all("h2", string="^Appendix")]'),
    ("read", "bench", "the paragraph about contributions", 'page.find("p", string="contributions").text'),
    ("read", "abstract", "the address behind TeX Source", 'page.find("a", string="TeX Source")["href"]'),
    ("read", "lasagne", "can I freeze it? show the paragraph", 'page.find("p", string="freeze").text'),
    ("read", "lasagne", "the paragraph that says asparagus", 'page.find("p", string="asparagus").text'),
    ("read", "dinner", "the paragraph with half-and-half in it", 'page.find("p", string="half-and-half").text'),
    ("read", "mains", "headings that have Roast in them", '[h.text for h in page.find_all("h2", string="Roast")]'),
    ("read", "mains", "the text about crispy duck", 'page.find("p", string="Crispy duck").text'),
    ("read", "psych", "the list items with Cognitive in them", '[li.text for li in page.find_all("li", string="Cognitive")]'),
    ("table", "iccv", "where was it in 1999?", ROWS + '    if cells[0].text == "1999":\n        print(cells[1].text)'),
    ("table", "iccv", "the years it was in Japan", ROWS + '    if "Japan" in cells[1].text:\n        print(cells[0].text)'),
    ("table", "iccv", "all the locations", '[row.find_all("td")[1].text for row in table.find_all("tr")[1:]]'),
    ("table", "iccv", "how many meetings are listed?", 'len(table.find_all("tr")) - 1'),
    ("table", "iccv", "the location in the last row", 'table.find_all("tr")[-1].find_all("td")[1].text'),
    ("table", "prize", "who won in 2013?", ROWS + '    if cells[0].text == "2013":\n        print(cells[1].text)'),
    ("table", "prize", "the names of all the winners", '[row.find_all("td")[1].text for row in table.find_all("tr")[1:]]'),
    ("table", "medranks", "the ranks for Cell biology", '[row.find_all("td")[-3].text for row in table.find_all("tr") if "Cell biology" in row.text]'),
    ("table", "medranks", "the highest percentile", 'max(float(cell.text) for row in table.find_all("tr") for cell in row.find_all("td") if re.fullmatch(r"\\d\\d\\.\\d\\d", cell.text))'),
    ("table", "scores", "the last number in the row for bm25", 'table.find("tr", string="bm25").find_all(["th", "td"])[-1].text'),
    ("table", "scores", "the models whose name starts with e5", '[row.find_all(["th", "td"])[0].text for row in table.find_all("tr") if row.find_all(["th", "td"])[0].text.startswith("e5")]'),
    ("table", "scores", "how many models have bge in their name?", 'len([row for row in table.find_all("tr") if "bge" in row.find_all(["th", "td"])[0].text])'),
    ("table", "apjbox", "the publisher", 'table.find("tr", string="Publisher").find_all(["th", "td"])[-1].text'),
    ("table", "apjbox", "who is the editor?", 'table.find("tr", string="Edited by").find_all(["th", "td"])[-1].text'),
    ("part", "aaai", "the first paragraph under Sponsors", 'parts = page.find_all(["h2", "p"])\nat = [p.text for p in parts].index("Sponsors")\nparts[at + 1].text'),
    ("part", "cell", "the first paragraph under Impact factor", 'parts = page.find_all(["h2", "p"])\nat = [p.text for p in parts].index("Impact factor")\nparts[at + 1].text'),
    ("part", "academic", "the paragraph right after the heading Book reviews", 'parts = page.find_all(["h3", "p"])\nat = [p.text for p in parts].index("Book reviews")\nparts[at + 1].text'),
    ("part", "dinner", "the heading that comes after Perfect Pot Roast", 'heads = [h.text for h in page.find_all("h2")]\nheads[heads.index("Perfect Pot Roast") + 1]'),
    ("part", "bench", "the first paragraph under 8 Conclusion", 'parts = page.find_all(["h2", "p"])\nat = [p.text for p in parts].index("8 Conclusion")\nparts[at + 1].text'),
    ("chain", "aaai", "open the International Conference on Machine Learning page and list its h2 headings", '[h.text for h in soup(page.find("a", string="^International Conference on Machine Learning")).find_all("h2")]'),
    ("chain", "advanced", "go to Advanced Functional Materials and get the discipline from its first table", 'other = soup(page.find("a", string="^Advanced Functional Materials"))\nother.find("table").find("tr", string="Discipline").find_all(["th", "td"])[-1].text'),
    ("chain", "chemrev", "open ACS Nano and show its title", 'soup(page.find("a", string="^ACS Nano")).title'),
    ("chain", "cell", "follow the link The Lancet and list the h2 headings there", '[h.text for h in soup(page.find("a", string="^The Lancet")).find_all("h2")]'),
    ("chain", "psych", "open the list for Physics and show its h3 headings", '[h.text for h in soup(page.find("a", string="^Physics$")).find_all("h3")]'),
    ("chain", "thinkers", "the title of the second result", 'found[1].find("h2").text'),
    ("chain", "thinkers", "the addresses of the first five results", '[r["href"] for r in found[:5]]'),
    ("act", "s_cell", "go to the article on The Lancet", 'site.click("The Lancet")'),
    ("act", "s_cell", "search Wikipedia for stem cells", 'site.fill("Search Wikipedia", "stem cells")\nsite.click("Search")'),
    ("act", "s_aaai", "open the page about Yann LeCun", 'site.click("Yann LeCun")'),
    ("act", "s_aaai", "go to the article International Conference on Machine Learning, then show its title", 'site.click("International Conference on Machine Learning")\nsite.page.title'),
    ("act", "s_lasagne", "close the terms of content use", 'site.click("Close Terms of Content Use")'),
    ("act", "s_lasagne", "type Ada in the box First Name", 'site.fill("First Name", "Ada")'),
    ("act", "s_dinner", "type turkey in the search box", 'site.fill("Search...", "turkey")'),
    ("act", "s_dinner", "open the Occasions submenu", 'site.click("Open Occasions submenu")'),
    ("act", "s_dinner", "open the recipe for Little Smokies", 'site.click("Little Smokies")'),
    ("act", "s_mains", "search for beef: only type it in the search box", 'site.fill("Search...", "beef")'),
    ("act", "s_mains", "open the Marinated Beets recipe", 'site.click("Marinated Beets recipe")'),
    ("act", "s_carol", "download this file", 'site.click("Download this file")'),
    ("act", "s_carol", "type Scrooge in the box Search Wikimedia Commons", 'site.fill("Search Wikimedia Commons", "Scrooge")'),
    ("act", "s_abstract", "export the BibTeX citation", 'site.click("export BibTeX citation")'),
    ("act", "s_abstract", "type tool retrieval in the box for searching papers", 'site.fill("Search papers", "tool retrieval")'),
    ("save", "iccv", "save the locations in research/iccv.md", 'places = [row.find_all("td")[1].text for row in table.find_all("tr")[1:]]\nego.note("research/iccv.md", "ICCV", places=places)'),
    ("save", "dinner", "save the h2 headings in research/christmas dinner.md", 'ego.note("research/christmas dinner.md", "Christmas dinner", headings=[h.text for h in page.find_all("h2")])'),
    ("save", "prize", "keep the winners in research/prize.md", 'names = [row.find_all("td")[1].text for row in table.find_all("tr")[1:]]\nego.note("research/prize.md", "Prize", names=names)'),
]


#: 320, 11: the last test, on pages no task before it opened. Written and committed before any model saw one; run once.
THIRD = len(TASKS)
KINDLE = "https://www.amazon.com/Hegel-Phenomenology-Decoded-Maryana-Rights-ebook/dp/B0F1ZDB5XG/ref=sr_1_11?dib_tag=se&keywords=The+Phenomenology+of+Spirit+by+G.W.F.+Hegel&qid=1797572412&s=books&sr=1-11"
WILL = "https://www.amazon.com/s?k=The+World+as+Will+and+Representation+by+Arthur+Schopenhauer&i=stripbooks"
HUNDRED, EXAMPLES = "https://www.shortform.com/best-books/genre/best-philosophy-books-of-all-time", IANA + "help/example-domains"
ABS, IEEE, PNAS = "https://arxiv.org/abs/", W + "IEEE_Transactions_on_Pattern_Analysis_and_Machine_Intelligence", W + "Proceedings_of_the_National_Academy_of_Sciences"
NEURIPS = W + "Conference_on_Neural_Information_Processing_Systems"
OPENINGS.update({
    "pnas": ("page", PNAS), "ncomms": ("page", W + "Nature_Communications"), "nmat": ("page", W + "Nature_Materials"), "neurips": ("page", NEURIPS),
    "iclr": ("page", W + "International_Conference_on_Learning_Representations"), "hundred": ("page", HUNDRED), "examples": ("page", EXAMPLES),
    "law": ("page", W + "List_of_law_journals"), "humanities": ("page", W + "List_of_humanities_journals"), "economics": ("page", W + "List_of_economics_journals"),
    "biology": ("page", W + "List_of_biology_journals"), "cachenet": ("page", ABS + "2007.01793"), "specter": ("page", ABS + "2612.23488"),
    "will": ("page", WILL), "kindle": ("page", KINDLE),
    "hydrogenbox": ("table", W + "International_Journal_of_Hydrogen_Energy", 0), "ieeebox": ("table", IEEE, 0), "bioresource": ("table", W + "Bioresource_Technology", 0),
    "jacsbox": ("table", W + "Journal_of_the_American_Chemical_Society", 0), "genranks": ("table", W + "Nature_Genetics", 1), "nmatbox": ("table", W + "Nature_Materials", 0), "energybox": ("table", W + "Energy_(journal)", 0),
    "s_pnas": ("site", PNAS), "s_neurips": ("site", NEURIPS), "s_examples": ("site", EXAMPLES), "s_specter": ("site", ABS + "2612.23488"),
    "s_steering": ("site", ABS + "2604.19018"), "s_will": ("site", WILL), "s_hundred": ("site", HUNDRED),
})
TASKS += [
    ("read", "pnas", "the paragraph about PNAS Nexus", 'page.find("p", string="PNAS Nexus").text'),
    ("read", "pnas", "who was the first managing editor? show the paragraph", 'page.find("p", string="first managing editor").text'),
    ("read", "pnas", "its h3 headings, all of them", '[h.text for h in page.find_all("h3")]'),
    ("read", "ncomms", "the paragraph about random number generation", 'page.find("p", string="random number generation").text'),
    ("read", "ncomms", "the paragraph that says who the founding editor was", 'page.find("p", string="Lesley Anson").text'),
    ("read", "nmat", "the paragraph that mentions review articles", 'page.find("p", string="review articles").text'),
    ("read", "neurips", "where was it held from 1987 until 2000? show the paragraph", 'page.find("p", string="From 1987 until 2000").text'),
    ("read", "neurips", "the paragraph about the Breiman Lectureship", 'page.find("p", string="Breiman Lectureship to").text'),
    ("read", "neurips", "how many h2 headings are there?", 'len(page.find_all("h2"))'),
    ("read", "iclr", "the paragraph about open peer review", 'page.find("p", string="peer review").text'),
    ("read", "hundred", "how many h2 headings does it have?", 'len(page.find_all("h2"))'),
    ("read", "hundred", "the paragraph about the Ring of Gyges", 'page.find("p", string="Ring of Gyges").text'),
    ("read", "hundred", "the paragraph with Snapchat in it", 'page.find("p", string="Snapchat").text'),
    ("read", "examples", "the paragraph that mentions ICANN", 'page.find("p", string="ICANN").text'),
    ("read", "examples", "the address behind Privacy Policy", 'page.find("a", string="Privacy Policy")["href"]'),
    ("read", "law", "the list items with Human Rights in them", '[li.text for li in page.find_all("li", string="Human Rights")]'),
    ("read", "humanities", "all the h2 headings", '[h.text for h in page.find_all("h2")]'),
    ("read", "economics", "list items that start with Review of", '[li.text for li in page.find_all("li", string="^Review of")]'),
    ("read", "biology", "how many list items have Biochemistry in them?", 'len(page.find_all("li", string="Biochemistry"))'),
    ("read", "cachenet", "the abstract", 'page.find("blockquote").text'),
    ("read", "specter", "where does the TeX Source link go?", 'page.find("a", string="TeX Source")["href"]'),
    ("read", "will", "the headings with Volume in them", '[h.text for h in page.find_all("h2", string="Volume")]'),
    ("read", "kindle", "the paragraph about the Master-Slave dialectic", 'page.find("p", string="Master-Slave").text'),
    ("table", "genranks", "all the categories", '[row.find_all("td")[1].text for row in table.find_all("tr")[1:]]'),
    ("table", "genranks", "the rank for Scopus", 'table.find("tr", string="Scopus").find_all("td")[2].text'),
    ("table", "genranks", "how many rows say Q1?", 'len([row for row in table.find_all("tr")[1:] if row.find_all("td")[4].text == "Q1"])'),
    ("table", "hydrogenbox", "who is its editor-in-chief?", 'table.find("tr", string="Edited by").find_all(["th", "td"])[-1].text'),
    ("table", "ieeebox", "since when has it come out?", 'table.find("tr", string="History").find_all(["th", "td"])[-1].text'),
    ("table", "bioresource", "its former names", 'table.find("tr", string="Former names").find_all(["th", "td"])[-1].text'),
    ("table", "jacsbox", "its impact factor", 'table.find("tr", string="Impact factor").find_all(["th", "td"])[-1].text'),
    ("table", "genranks", "the percentile for Scopus", 'table.find("tr", string="Scopus").find_all("td")[3].text'),
    ("table", "genranks", "the ranks for Genetics & Heredity", '[row.find_all("td")[2].text for row in table.find_all("tr") if "GENETICS & HEREDITY" in row.text]'),
    ("table", "genranks", "all the sources", '[row.find_all("td")[0].text for row in table.find_all("tr")[1:]]'),
    ("table", "genranks", "the lowest percentile", 'min(float(row.find_all("td")[3].text) for row in table.find_all("tr")[1:])'),
    ("table", "nmatbox", "who publishes it?", 'table.find("tr", string="Publisher").find_all(["th", "td"])[-1].text'),
    ("table", "nmatbox", "how often does it come out?", 'table.find("tr", string="Frequency").find_all(["th", "td"])[-1].text'),
    ("table", "energybox", "the name of its editor", 'table.find("tr", string="Edited by").find_all(["th", "td"])[-1].text'),
    ("table", "energybox", "the language", 'table.find("tr", string="Language").find_all(["th", "td"])[-1].text'),
    ("part", "ncomms", "the first paragraph under Subjournals", 'parts = page.find_all(["h2", "p"])\nat = [p.text for p in parts].index("Subjournals")\nparts[at + 1].text'),
    ("part", "neurips", "the first paragraph under Topics", 'parts = page.find_all(["h2", "p"])\nat = [p.text for p in parts].index("Topics")\nparts[at + 1].text'),
    ("part", "nmat", "the first paragraph under Coverage", 'parts = page.find_all(["h2", "p"])\nat = [p.text for p in parts].index("Coverage")\nparts[at + 1].text'),
    ("part", "hundred", "the heading that comes after Walden", 'heads = [h.text for h in page.find_all("h2")]\nheads[heads.index("Walden") + 1]'),
    ("part", "humanities", "the heading right after Music", 'heads = [h.text for h in page.find_all("h2")]\nheads[heads.index("Music") + 1]'),
    ("chain", "ncomms", "go to the article on Nature and show its h2 headings", '[h.text for h in soup("https://en.wikipedia.org/wiki/Nature_(journal)").find_all("h2")]'),
    ("chain", "neurips", "open the International Conference on Machine Learning page and show its title", 'soup(page.find("a", string="^International Conference on Machine Learning")).title'),
    ("chain", "iclr", "open the Conference on Neural Information Processing Systems page and list its h2 headings", '[h.text for h in soup(page.find("a", string="^Conference on Neural Information Processing Systems")).find_all("h2")]'),
    ("chain", "biology", "open the list for Chemistry and show its title", 'soup(page.find("a", string="^Chemistry$")).title'),
    ("chain", "examples", "follow the link Time Zone Database and list the h2 headings there", '[h.text for h in soup(page.find("a", string="^Time Zone Database$")).find_all("h2")]'),
    ("act", "s_pnas", "search Wikipedia for coral reefs", 'site.fill("Search Wikipedia", "coral reefs")\nsite.click("Search")'),
    ("act", "s_pnas", "type tides in the search box", 'site.fill("Search Wikipedia", "tides")'),
    ("act", "s_neurips", "go to the page about Terrence Sejnowski", 'site.click("Terrence Sejnowski")'),
    ("act", "s_neurips", "hide the main menu", 'site.click("Hide Main menu")'),
    ("act", "s_neurips", "visit the International Conference on Machine Learning article, then give its title", 'site.click("International Conference on Machine Learning")\nsite.page.title'),
    ("act", "s_examples", "open the page of the Time Zone Database", 'site.click("Time Zone Database")'),
    ("act", "s_examples", "go to Number Resources and show its title", 'site.click("Number Resources")\nsite.page.title'),
    ("act", "s_specter", "open the menu", 'site.click("Open menu")'),
    ("act", "s_specter", "type patent retrieval in the box for searching papers", 'site.fill("Search papers", "patent retrieval")'),
    ("act", "s_specter", "show the related papers", 'site.click("Related Papers")'),
    ("act", "s_steering", "get the BibTeX citation: press its export button", 'site.click("export BibTeX citation")'),
    ("act", "s_steering", "go to the page of Julian Skifstad", 'site.click("Julian Skifstad")'),
    ("act", "s_will", "search Amazon for Kant", 'site.fill("Search Amazon", "Kant")\nsite.click("Go")'),
    ("act", "s_will", "go back to the top", 'site.click("Back to top")'),
    ("act", "s_hundred", "toggle the navigation menu", 'site.click("Toggle navigation menu")'),
    ("save", "genranks", "save the categories in research/categories.md", 'names = [row.find_all("td")[1].text for row in table.find_all("tr")[1:]]\nego.note("research/categories.md", "Categories", names=names)'),
    ("save", "humanities", "save the h2 headings in research/humanities.md", 'ego.note("research/humanities.md", "Humanities", headings=[h.text for h in page.find_all("h2")])'),
    ("save", "genranks", "keep the sources in research/ranks.md", 'sources = [row.find_all("td")[0].text for row in table.find_all("tr")[1:]]\nego.note("research/ranks.md", "Ranks", sources=sources)'),
]

FOURTH = len(TASKS)
NOTEBOOK = 'ego.open("Journals and Publications")'
#: The whole harness (328: "tailor our 100 or so tasks with the small language models always driving code usage and essentially the
#: full-harness ... triggering new quantized models with system prompts and instructions, searching throughout"): searches with their
#: places as true or false, other models called, a tool written, another notebook read. Written before any model saw one.
TASKS += [
    ("search", "radix", "search everywhere for compressed tries", 'search("compressed tries")'),
    ("search", "trie", "search only my own notes for suffix trees", 'search("suffix trees", world=False, web=False)'),
    ("search", "textiles", "search the web for moth damage in wool", 'search("moth damage in wool", world=False, ego=False)'),
    ("search", "nature", "look in the pages already read for impact factor", 'search("impact factor", web=False, ego=False)'),
    ("search", "lasagna", "find ricotta in my notes and the pages already read, not on the internet", 'search("ricotta", web=False)'),
    ("search", "arxiv", "the first 3 web results for sparse autoencoders", 'search("sparse autoencoders", world=False, ego=False, k=3)'),
    ("search", "lancet", "search the pages already read for peer review and list the addresses of the results", '[r["url"] for r in search("peer review", web=False, ego=False)]'),
    ("search", "nejm", "search the pages already read for influenza and show the title of the page the best result is from", 'soup(search("influenza", web=False, ego=False)[0]).title'),
    ("model", "lancet", "let the chat model put the paragraph about Wakefield in one sentence", 'chat = model.load("chat")\nchat("In one sentence: " + page.find("p", string="Wakefield").text)'),
    ("model", "radix", "let the chat model, told that it is a teacher of small children, explain the first paragraph", 'chat = model.load("chat", "You are a teacher of small children.")\nchat("Explain: " + page.find("p").text)'),
    ("model", "textiles", "translate the h2 headings into French with the chat model", 'chat = model.load("chat")\nchat("Translate into French: " + ", ".join(h.text for h in page.find_all("h2")))'),
    ("model", "scholar", "ask the chat model what the first publication of the table is about", 'chat = model.load("chat")\nchat("What is this journal about? " + table.rows[0]["Publication"].text)'),
    ("model", "trie", "let jev choose the h2 heading that fits the word history best", 'jev = model.load("jev")\njev.decide("history", [h.text for h in page.find_all("h2")])["choice"]'),
    ("model", "found", "keep the results that are about costumes, jev decides", 'jev = model.load("jev")\n[r for r in found if jev.decide(r, ["about costumes", "something else"])["choice"] == "about costumes"]'),
    ("model", "medical", "the names of the first ten journals whose specialty jev takes for surgery", 'jev = model.load("jev")\n[row["Name"].text for row in table.rows if jev.decide(row["Specialty"], ["surgery", "something else"])["choice"] == "surgery"][:10]'),
    ("model", "nature", "one sentence from the chat model about each of the first three h2 headings", 'chat = model.load("chat")\n[chat("One sentence about " + h.text) for h in page.find_all("h2")[:3]]'),
    ("tool", "radix", "a function first_words(address) that gives the first paragraph of a page", 'def first_words(address):\n    return soup(address).find("p").text'),
    ("tool", "trie", "a function headings_with(address, word) that lists the headings of a page that hold a word", 'def headings_with(address, word):\n    return [h.text for h in soup(address).find_all(["h2", "h3"], string=word)]'),
    ("tool", "lancet", "a function ask_page(address, question) that lets the chat model answer a question from the first paragraph of a page", 'def ask_page(address, question):\n    return model.load("chat")(question + " " + soup(address).find("p").text)'),
    ("tool", "scholar", "a function above(table, least) that gives the publications with an h5-median over least", 'def above(table, least):\n    return [row["Publication"].text for row in table.rows if row["h5-median"] > least]'),
    ("tool", "nature", "a function read_titles(word) that gives the titles of the pages already read whose address has a word in it", 'def read_titles(word):\n    return [soup(u).title for u in world.pages(word)]'),
    ("link", "radix", "the index of the notebook Journals and Publications", NOTEBOOK + ".index"),
    ("link", "trie", "the website of each journal in the index of the notebook Journals and Publications", '[row["Website"] for row in %s.index]' % NOTEBOOK),
    ("link", "lancet", "what the function short of the notebook Journals and Publications makes of this page's title", NOTEBOOK + ".short(page.title)"),
    ("link", "nejm", "which of my notes have journals in their name?", 'ego.pages("journals")'),
    ("link", "nature", "which pages of iana.org have been read?", 'world.pages("iana.org")'),
    ("save", "textiles", "save the chat model's one-sentence summary of the paragraph about light in research/light.md", 'chat = model.load("chat")\nshort = chat("In one sentence: " + page.find("p", string="light").text)\nego.note("research/light.md", "Light", summary=short)'),
    ("search", "books", "search the pages already read for wool and let the chat model sum up the best result", 'best = search("wool", web=False, ego=False)[0]\nchat = model.load("chat")\nchat("Sum up: " + best.text)'),
    ("search", "lasagna", "search the web for christmas cookie recipes and keep the results jev takes for a list of recipes", 'jev = model.load("jev")\nfound = search("christmas cookie recipes", world=False, ego=False)\n[r for r in found if jev.decide(r, ["a list of recipes", "something else"])["choice"] == "a list of recipes"]'),
]
#: How a tool that was written is tried: its name, and the call put under the cell.
TRIED = {"first_words": 'first_words("%s")' % (W + "Trie"), "headings_with": 'headings_with("%s", "study")' % (W + "The_Lancet"), "above": "above(table, 700)",
         "ask_page": 'ask_page("%s", "What is it for?")' % (W + "Radix_tree"), "read_titles": 'read_titles("Nature_M")'}


FIFTH = len(TASKS)
#: Wishes somebody else wrote: an agent that was told what a notebook can do and what is on twelve of the pages, and no call of ours.
#: 2026-12-28; the right answers are mine, written before any model saw a wish.
TASKS += [
    ("read", "trie", "List every heading on this page in the order it appears.", '[h.text for h in page.find_all(["h1", "h2", "h3", "h4", "h5", "h6"])]'),
    ("read", "trie", "Pull out the paragraph under the history heading that mentions how the word trie is pronounced.", 'page.section("History").find("p", string="pronounc")'),
    ("model", "trie", "Send the section about replacing hash tables to the chat model and ask for three plain reasons to use a trie.", 'chat = model.load("chat")\nchat("Give three plain reasons to use a trie: " + page.section("Replacing other data structures").text)'),
    ("save", "trie", "Save the opening overview paragraphs into a note at study/trie-overview.md.", 'ego.note("study/trie-overview.md", "Trie overview", overview=[p.text for p in page.find_all("p")[:3]])'),
    ("read", "nature", "Count how many tables appear on the page and show the header row of each.", 'tables = page.find_all("table")\nprint(len(tables))\n[t.find("tr") for t in tables]'),
    ("read", "nature", "Give me the full list of journals under the communications journals heading.", '[a.text for a in page.section("Communications journals").find_all("li")]'),
    ("model", "nature", "Let the chooser pick one item from the landmark papers section that would most interest a biology student.", 'jev = model.load("jev")\njev.decide("would most interest a biology student", [li.text for li in page.section("Landmark papers").find_all("li")])["choice"]'),
    ("search", "nature", "Search my saved web pages to see which other pages mention the journal Nature.", 'search("journal Nature", web=False, ego=False)'),
    ("read", "lancet", "List every subheading under the scientific controversies heading.", '[h.text for h in page.section("Scientific controversies").find_all("h3")]'),
    ("read", "lancet", "Show the table from the 2024 journal ranking summary section.", 'page.section("Journal ranking summary (2024)").find("table")'),
    ("model", "lancet", "Pass the Andrew Wakefield section to the chat model and ask for a calm two-sentence summary.", 'chat = model.load("chat")\nchat("A calm two-sentence summary: " + page.section("Andrew Wakefield").text)'),
    ("tool", "lancet", "Make a small function I can use again in later cells to grab any section by its heading name.", 'def get_section(name):\n    return page.section(name)'),
    ("read", "lasagna", "Grab the list of items under the equipment heading.", '[li.text for li in page.section("Equipment").find_all("li")]'),
    ("read", "lasagna", "Pull out every paragraph under the make ahead and freezing instructions heading.", 'page.section("Make Ahead and Freezing Instructions").find_all("p")'),
    ("model", "lasagna", "Have the chooser pick the best option from the recipe variations list for someone avoiding red meat.", 'jev = model.load("jev")\njev.decide("avoiding red meat", [li.text for li in page.section("Recipe Variations").find_all("li")])["choice"]'),
    ("save", "lasagna", "Save the ingredients list into a note at kitchen/lasagna-shopping.md.", 'ego.note("kitchen/lasagna-shopping.md", "Lasagna shopping", ingredients=[li.text for li in page.section("Ingredients").find_all("li")])'),
    ("read", "textiles", "Pull out all bullet points under the pest treatment heading.", '[li.text for li in page.section("Pest Treatment").find_all("li")]'),
    ("read", "textiles", "Show every link listed under the explore related topics heading.", 'page.section("Explore Related Topics").find_all("a")'),
    ("search", "textiles", "Check my own notes to see if I wrote anything about storing textiles before.", 'search("storing textiles", world=False, web=False)'),
    ("save", "textiles", "Save the paragraphs from the handling textiles section to a note named care/handling.md.", 'ego.note("care/handling.md", "Handling", paragraphs=[p.text for p in page.section("Handling Textiles").find_all("p")])'),
    ("read", "iana", "Display the single table on this page with all of its rows.", 'page.find("table")'),
    ("read", "iana", "Gather every link inside the section called The Organization.", 'page.section("The Organization").find_all("a")'),
    ("model", "iana", "Send the opening paragraphs to the chat model and ask it to explain what IANA does in simple words.", 'chat = model.load("chat")\nchat("What does IANA do, in simple words? " + " ".join(p.text for p in page.find_all("p")[:3]))'),
    ("model", "iana", "Let the chooser decide which heading on this page best helps someone looking for old reports.", 'jev = model.load("jev")\njev.decide("looking for old reports", [h.text for h in page.find_all(["h2", "h3"])])["choice"]'),
    ("read", "arxiv", "Show everything written under the submission history heading.", 'page.section("Submission history")'),
    ("read", "arxiv", "Find the link on the page that goes to the DBLP bibliography.", 'page.find("a", string="listing")'),
    ("model", "arxiv", "Give the longest paragraph on the page to the chat model and ask for one plain sentence telling what the paper is about.", 'chat = model.load("chat")\nchat("One plain sentence on what this paper is about: " + max((p.text for p in page.find_all("p")), key=len))'),
    ("tool", "arxiv", "Create a reusable function that pulls all links to PDF files from whichever page is open.", 'def pdf_links(page):\n    return page.find_all("a", href="pdf")'),
    ("read", "medical", "Filter the table for every row whose language is Spanish.", '[row for row in table.rows if row["Language"] == "Spanish"]'),
    ("search", "medical", "Look up the publisher of Acimed on the internet to see what country it is in.", 'search("Acimed publisher country", world=False, ego=False)'),
    ("model", "medical", "Have the chooser pick one journal from the first ten rows that fits someone studying health data.", 'jev = model.load("jev")\njev.decide("studying health data", [row["Name"].text for row in table.rows[:10]])["choice"]'),
    ("tool", "medical", "Write a small function I can reuse later to return all rows matching a given specialty from a table.", 'def by_specialty(table, specialty):\n    return [row for row in table.rows if specialty.lower() in row["Specialty"].text.lower()]'),
    ("read", "botany", "Show only the rows in the table published four issues per year.", '[row for row in table.rows if "4 issues per year" in row["Publication Frequency"].text]'),
    ("read", "botany", "Sort the table rows from the earliest starting year to the latest.", 'sorted(table.rows, key=lambda row: row["Publication History"].text[:4])'),
    ("search", "botany", "Look up Rancho Santa Ana Botanic Garden on the internet to find what state it is in.", 'search("Rancho Santa Ana Botanic Garden state", world=False, ego=False)'),
    ("save", "botany", "Save the journal names and their links from the table in a note at reading/botany-journals.md.", 'ego.note("reading/botany-journals.md", "Botany journals", journals=[row["Journal"] for row in table.rows])'),
    ("read", "prize", "List the winners from the table in order from the earliest year to the latest.", '[row["Winner(s)"].text for row in reversed(table.rows)]'),
    ("search", "prize", "Search the internet to find which university Edward Adelson teaches at.", 'search("Edward Adelson university", world=False, ego=False)'),
    ("model", "prize", "Send the 2021 winner's name from the table to the chat model and ask for a two-sentence introduction.", 'chat = model.load("chat")\nchat("A two-sentence introduction of " + [row["Winner(s)"].text for row in table.rows if row["Year"] == 2021][0])'),
    ("tool", "prize", "Make a reusable function that takes a year and returns the winner from a table like this.", 'def winner(table, year):\n    return [row["Winner(s)"].text for row in table.rows if row["Year"] == year]'),
    ("read", "regions", "Show the area covered for the ARIN row in the table.", '[row["Area Covered"].text for row in table.rows if row["Registry"] == "ARIN"]'),
    ("read", "regions", "Count how many registries in the table include Caribbean Islands in their area covered.", 'len([row for row in table.rows if "Caribbean" in row["Area Covered"].text])'),
    ("model", "regions", "Let the chooser pick which registry from the table covers someone living in Brazil.", 'jev = model.load("jev")\njev.decide("living in Brazil", [row["Registry"].text + ": " + row["Area Covered"].text for row in table.rows])["choice"]'),
    ("save", "regions", "Write the whole table of registries and areas to a note at internet/regions.md.", 'ego.note("internet/regions.md", "Regions", table=table)'),
    ("read", "scholar", "Find every publication in the table with an h5-median above 800.", '[row["Publication"].text for row in table.rows if row["h5-median"] > 800]'),
    ("read", "scholar", "Work out the average h5-index for the top ten rows in the table.", 'sum(row["h5-index"] for row in table.rows[:10]) / 10'),
    ("search", "scholar", "Look in my own notes to see which of the top five publications I already wrote about.", '[row["Publication"].text for row in table.rows[:5] if search(row["Publication"].text, world=False, web=False)]'),
    ("tool", "scholar", "Build a small function for later cells that takes a publication name and gives back its h5-index.", 'def h5_index(name):\n    return [row["h5-index"] for row in table.rows if row["Publication"] == name][0]'),
]
#: Where a wish leaves it open: the other right answers.
EITHER = {
    "List every heading on this page in the order it appears.": ['[h.text for h in page.find_all(["h2", "h3"])]', '[h.text for h in page.find_all(["h1", "h2", "h3"])]', '[h.text for h in page.find_all(["h2", "h3", "h4"])]'],
    "Send the section about replacing hash tables to the chat model and ask for three plain reasons to use a trie.": ['chat = model.load("chat")\nchat("Give three plain reasons to use a trie: " + page.section("hash tables").text)'],
    "Give me the full list of journals under the communications journals heading.": ['page.section("Communications journals")'],
    "Display the single table on this page with all of its rows.": ["page.table.rows"],
    "Gather every link inside the section called The Organization.": ['[a["href"] for a in page.section("The Organization").find_all("a")]'],
    "Send the opening paragraphs to the chat model and ask it to explain what IANA does in simple words.": ['chat = model.load("chat")\nchat("What does IANA do, in simple words? " + page.find("p").text)'],
    "Let the chooser decide which heading on this page best helps someone looking for old reports.": ['jev = model.load("jev")\njev.decide("looking for old reports", [h.text for h in page.find_all("h2")])["choice"]'],
    "Find the link on the page that goes to the DBLP bibliography.": ['page.find("a", href="dblp")', 'page.find("a", string="bibtex")'],
    "Give the longest paragraph on the page to the chat model and ask for one plain sentence telling what the paper is about.": ['chat = model.load("chat")\nchat("One plain sentence on what this paper is about: " + page.find("blockquote").text)'],
    "Filter the table for every row whose language is Spanish.": ['[row for row in table.rows if "Spanish" in row["Language"].text]'],
    "Look up the publisher of Acimed on the internet to see what country it is in.": ['search("National Center of Information on Medical Sciences in Cuba", world=False, ego=False)', 'search("Acimed publisher", world=False, ego=False)'],
    "Have the chooser pick one journal from the first ten rows that fits someone studying health data.": ['jev = model.load("jev")\njev.decide("studying health data", [row["Name"].text + ": " + row["Specialty"].text for row in table.rows[:10]])["choice"]'],
    "List the winners from the table in order from the earliest year to the latest.": ['[(row["Year"].text, row["Winner(s)"].text) for row in reversed(table.rows)]', 'sorted(table.rows, key=lambda row: row["Year"].text)'],
    "Count how many registries in the table include Caribbean Islands in their area covered.": ['len([row for row in table.rows if "Caribbean Islands" in row["Area Covered"].text])'],
    "Let the chooser pick which registry from the table covers someone living in Brazil.": ['jev = model.load("jev")\njev.decide("living in Brazil", [row["Area Covered"].text for row in table.rows])["choice"]', 'jev = model.load("jev")\njev.decide("living in Brazil", [row["Registry"].text for row in table.rows])["choice"]'],
    "Write the whole table of registries and areas to a note at internet/regions.md.": ['ego.note("internet/regions.md", "Regions", regions=[[c.text for c in row.children] for row in table.rows])'],
    "Find every publication in the table with an h5-median above 800.": ['[row for row in table.rows if row["h5-median"] > 800]'],
    "Work out the average h5-index for the top ten rows in the table.": ['round(sum(row["h5-index"] for row in table.rows[:10]) / 10)'],
    "Look in my own notes to see which of the top five publications I already wrote about.": ['[search(row["Publication"].text, world=False, web=False) for row in table.rows[:5]]'],
}

SIXTH = len(TASKS)
#: A second set by the same agent, about other pages: read only once the helpers were as they are.
TASKS += [
    ("read", "radix", "Show the single table on this page together with its headers.", 'page.find("table")'),
    ("read", "radix", "Pull out all paragraphs under the history heading.", 'page.section("History").find_all("p")'),
    ("model", "radix", "Send the applications section to the chat model and ask for three real-world uses in plain words.", 'chat = model.load("chat")\nchat("Three real-world uses in plain words: " + page.section("Applications").text)'),
    ("save", "radix", "Save the bullet points from the variants section into a note at cs/radix-variants.md.", 'ego.note("cs/radix-variants.md", "Radix variants", points=page.section("Variants").text)'),
    ("read", "nejm", "Count the lists on this page and show the first item of each one.", 'lists = page.find_all(["ul", "ol"])\nprint(len(lists))\n[x.find("li") for x in lists]'),
    ("read", "nejm", "Grab the paragraphs under the Ingelfinger rule heading.", 'page.section("Ingelfinger rule").find_all("p")'),
    ("model", "nejm", "Let the chooser pick which section on the page would best teach someone about a past ethical scandal.", 'jev = model.load("jev")\njev.decide("a past ethical scandal", [h.text for h in page.find_all(["h2", "h3"])])["choice"]'),
    ("search", "nejm", "Check my saved web pages to see which ones mention The New England Journal of Medicine.", 'search("The New England Journal of Medicine", web=False, ego=False)'),
    ("read", "neurips", "List all the headings on this page except see also, references, and external links.", '[h.text for h in page.find_all(["h1", "h2", "h3"]) if h.text not in ("See also", "References", "External links")]'),
    ("read", "neurips", "Pull out all paragraphs under the NeurIPS consistency experiment heading.", 'page.section("NeurIPS consistency experiment").find_all("p")'),
    ("model", "neurips", "Pass the NeurIPS consistency experiment text to the chat model and ask what the experiment proved in two sentences.", 'chat = model.load("chat")\nchat("What did the experiment prove, in two sentences? " + page.section("NeurIPS consistency experiment").text)'),
    ("tool", "neurips", "Make a small function I can reuse in later cells to list every link inside a named section.", 'def links_in(name):\n    return page.section(name).find_all("a")'),
    ("read", "humanities", "Collect all journal names listed under the semiotics heading.", '[li.text for li in page.find("h2", string="Semiotics").find_next("ul").find_all("li")]'),
    ("read", "humanities", "Count how many tables are on the page and show how many rows each one has.", 'tables = page.find_all("table")\nprint(len(tables))\n[len(t.rows) for t in tables]'),
    ("model", "humanities", "Have the chooser pick one journal from the Oriental studies list for someone studying Armenian history.", 'jev = model.load("jev")\njev.decide("Armenian history", [li.text for li in page.section("Oriental studies").find_all("li")])["choice"]'),
    ("save", "humanities", "Write all links under the medical humanities heading to a note at reading/medical-humanities.md.", 'ego.note("reading/medical-humanities.md", "Medical humanities", links=page.section("Medical humanities").find_all("a"))'),
    ("read", "guide", "Pull out all lists found under the journal directories heading.", 'page.section("Journal Directories")'),
    ("read", "guide", "Gather every link listed under the journal finders heading.", 'page.section("Journal Finders").find_all("a")'),
    ("search", "guide", "Look in my own notes to see if I already wrote down any of the journal directories on this page.", 'search("journal directories", world=False, web=False)'),
    ("save", "guide", "Save the opening paragraphs from the introduction section into a note called writing/journal-guide.md.", 'ego.note("writing/journal-guide.md", "Journal guide", intro=page.section("Introduction").find_all("p"))'),
    ("read", "baking", "Find every heading on the page that includes the word vegan.", '[h.text for h in page.find_all(["h1", "h2", "h3", "h4"], string="vegan")]'),
    ("read", "baking", "List all headings on the page that mention stollen.", '[h.text for h in page.find_all(["h1", "h2", "h3", "h4"], string="stollen")]'),
    ("model", "baking", "Send the paragraphs under White forest pandoro cake to the chat model and ask what makes it festive.", 'chat = model.load("chat")\nchat("What makes it festive? " + page.section("White forest pandoro cake").text)'),
    ("model", "baking", "Let the chooser pick one recipe heading from the page for someone who wants small bite-sized treats.", 'jev = model.load("jev")\njev.decide("small bite-sized treats", [h.text for h in page.find_all("h3")])["choice"]'),
    ("read", "dinner", "Show all recipe headings on the page that use a slow cooker or an air fryer.", '[h.text for h in page.find_all(["h2", "h3"]) if "Slow Cooker" in h.text or "Air Fryer" in h.text]'),
    ("read", "dinner", "Pull out the paragraphs under the Creamy Mashed Potatoes and Garlic Green Beans headings.", '[page.find("h2", string="Creamy Mashed Potatoes").find_next("p"), page.find("h2", string="Garlic Green Beans").find_next("p")]'),
    ("model", "dinner", "Give the list of headings to the chat model and ask it to group them into starters, mains, sides, and dessert.", 'chat = model.load("chat")\nchat("Group into starters, mains, sides and dessert: " + ", ".join(h.text for h in page.find_all(["h2", "h3"])))'),
    ("tool", "dinner", "Create a small function I can use again to grab the paragraph right below any given heading.", 'def below(heading):\n    return page.find("h2", string=heading).find_next("p")'),
    ("read", "numbers", "Show both tables on this page with their row counts.", '[(t, len(t.rows)) for t in page.find_all("table")]'),
    ("search", "numbers", "Look up RIR allocation data on the internet to see what those five organizations do.", 'search("RIR allocation data", world=False, ego=False)'),
    ("model", "numbers", "Have the chooser pick which heading on this page is right for reporting spam or network abuse.", 'jev = model.load("jev")\njev.decide("reporting spam or network abuse", [h.text for h in page.find_all(["h2", "h3"])])["choice"]'),
    ("tool", "numbers", "Build a reusable function that lists every link under a given heading on a page like this.", 'def links_under(page, heading):\n    return page.section(heading).find_all("a")'),
    ("read", "zones", "Extract the single table on this page.", 'page.find("table")'),
    ("read", "zones", "Show the links listed under the sources and links heading.", 'page.section("Sources and Links").find_all("a")'),
    ("search", "zones", "Look up the IANA time zone database on the internet to see who currently maintains it.", 'search("IANA time zone database maintainer", world=False, ego=False)'),
    ("save", "zones", "Save the paragraphs under theory and pragmatics into a note at reference/tz-theory.md.", 'ego.note("reference/tz-theory.md", "Tz theory", paragraphs=page.section("Theory and Pragmatics").find_all("p"))'),
    ("read", "genranks", "Find the row in the table with the highest percentile.", 'max(table.rows, key=lambda row: row["Percentile"])'),
    ("search", "genranks", "Check my saved web pages to see if any of them mention Nature Genetics.", 'search("Nature Genetics", web=False, ego=False)'),
    ("model", "genranks", "Send the whole table to the chat model and ask what Q1 means in simple terms.", 'chat = model.load("chat")\nchat("What does Q1 mean, in simple terms? " + table.text)'),
    ("tool", "genranks", "Make a small function I can reuse to get the rank from any table row matching a given source.", 'def rank_of(table, source):\n    return [row["Rank"].text for row in table.rows if source in row["Source"].text]'),
    ("read", "venues", "List the year and location for every row in the table that has a number under Accepted.", '[(row["Year"].text, row["Location"].text) for row in table.rows if re.search(r"[0-9]", row["Accepted"].text)]'),
    ("read", "venues", "Find the row with the largest number in the accepted column.", 'max((row for row in table.rows if re.search("[0-9]", row["Accepted"].text)), key=lambda row: row["Accepted"])'),
    ("model", "venues", "Let the chooser pick which location in the table is in South America.", 'jev = model.load("jev")\njev.decide("in South America", [row["Location"].text for row in table.rows])["choice"]'),
    ("save", "venues", "Save the year, location, and accepted columns from the table to a note at conf/icml-venues.md.", 'ego.note("conf/icml-venues.md", "Icml venues", rows=[{"Year": row["Year"].text, "Location": row["Location"].text, "Accepted": row["Accepted"].text} for row in table.rows])'),
    ("read", "tenbooks", "List every book title and author from the book headings on this page.", '[h.text for h in page.find_all(["h2", "h3"]) if " by " in h.text]'),
    ("read", "tenbooks", "Pull out the paragraphs under the Tao Te Ching heading.", 'page.section("Tao Te Ching").find_all("p")'),
    ("search", "tenbooks", "Search my own notes to see which of the ten books on this page I already took notes on.", '[h.text for h in page.find_all(["h2", "h3"]) if " by " in h.text and search(h.text, world=False, web=False)]'),
    ("tool", "tenbooks", "Set up a reusable function that returns the author's name from any book heading shaped like title by author.", 'def author(heading):\n    return heading.split(" by ")[-1]'),
]
EITHER.update({
    "Show the single table on this page together with its headers.": ['page.find_all("table")'],
    "Count the lists on this page and show the first item of each one.": ['lists = page.find_all("ul")\nprint(len(lists))\n[x.find("li") for x in lists]'],
    "Let the chooser pick which section on the page would best teach someone about a past ethical scandal.": ['jev = model.load("jev")\njev.decide("a past ethical scandal", [h.text for h in page.find_all("h2")])["choice"]', 'jev = model.load("jev")\njev.decide("a past ethical scandal", [h.text for h in page.headings])["choice"]'],
    "List all the headings on this page except see also, references, and external links.": ['[h.text for h in page.find_all("h2") if h.text not in ("See also", "References", "External links")]', '[h.text for h in page.find_all(["h2", "h3"]) if h.text not in ("See also", "References", "External links")]', '[h.text for h in page.headings if h.text not in ("See also", "References", "External links")]'],
    "Collect all journal names listed under the semiotics heading.": ['[a.text for a in page.find("h2", string="Semiotics").find_next("ul").find_all("a")]'],
    "Count how many tables are on the page and show how many rows each one has.": ['tables = page.find_all("table")\nprint(len(tables))\n[len(t.find_all("tr")) for t in tables]'],
    "Have the chooser pick one journal from the Oriental studies list for someone studying Armenian history.": ['jev = model.load("jev")\njev.decide("Armenian history", [a.text for a in page.section("Oriental studies").find_all("a")])["choice"]'],
    "Pull out all lists found under the journal directories heading.": ['[a.text for a in page.section("Journal Directories").find_all("a")]'],
    "Look in my own notes to see if I already wrote down any of the journal directories on this page.": ['[search(a.text, world=False, web=False) for a in page.section("Journal Directories").find_all("a")]'],
    "Let the chooser pick one recipe heading from the page for someone who wants small bite-sized treats.": ['jev = model.load("jev")\njev.decide("small bite-sized treats", [h.text for h in page.find_all("h2")])["choice"]', 'jev = model.load("jev")\njev.decide("small bite-sized treats", [h.text for h in page.find_all(["h2", "h3"])])["choice"]', 'jev = model.load("jev")\njev.decide("small bite-sized treats", [h.text for h in page.headings])["choice"]'],
    "Give the list of headings to the chat model and ask it to group them into starters, mains, sides, and dessert.": ['chat = model.load("chat")\nchat("Group into starters, mains, sides and dessert: " + ", ".join(h.text for h in page.find_all("h2")))'],
    "Show both tables on this page with their row counts.": ['[(t, len(t.find_all("tr"))) for t in page.find_all("table")]', 'for t in page.find_all("table"):\n    print(len(t.rows))\n    print(t.text)'],
    "Look up RIR allocation data on the internet to see what those five organizations do.": ['search("RIR organizations", world=False, ego=False)'],
    "Have the chooser pick which heading on this page is right for reporting spam or network abuse.": ['jev = model.load("jev")\njev.decide("reporting spam or network abuse", [h.text for h in page.find_all("h2")])["choice"]', 'jev = model.load("jev")\njev.decide("reporting spam or network abuse", [h.text for h in page.headings])["choice"]'],
    "Extract the single table on this page.": ['page.find("table").rows'],
    "Look up the IANA time zone database on the internet to see who currently maintains it.": ['search("IANA time zone database", world=False, ego=False)'],
    "Send the whole table to the chat model and ask what Q1 means in simple terms.": ['chat = model.load("chat")\nchat("What does Q1 mean, in simple terms? " + table.md)'],
    "List the year and location for every row in the table that has a number under Accepted.": ['[(row["Year"].text, row["Location"].text) for row in table.rows if row["Accepted"].text]'],
    "Let the chooser pick which location in the table is in South America.": ['jev = model.load("jev")\njev.decide("in South America", [row["Location"].text + ", " + row["Country"].text for row in table.rows])["choice"]'],
    "List every book title and author from the book headings on this page.": ['[h.text.split(" by ") for h in page.find_all(["h2", "h3"]) if " by " in h.text]'],
    "Search my own notes to see which of the ten books on this page I already took notes on.": ['[search(h.text, world=False, web=False) for h in page.find_all(["h2", "h3"]) if " by " in h.text]'],
})

SEVENTH = len(TASKS)
#: The third and last set by the same agent: its right answers were written before any model saw it, and the code stood still.
TASKS += [
    ("read", "science", "Who is listed as the editor in the first table on this page?", 'page.find("table").find("tr", "Edited by")'),
    ("read", "science", "Which two cities have offices for this journal according to the second paragraph?", 'page.find_all("p")[1]'),
    ("model", "science", "Send the Availability section to the chat assistant and ask when articles become free to read.", 'chat = model.load("chat")\nchat("When do articles become free to read? " + page.section("Availability").text)'),
    ("save", "science", "Save the three links under the See also heading into a note at reading/science_related.md.", 'ego.note("reading/science_related.md", "Science related", links=page.section("See also").find_all("a"))'),
    ("read", "pnas", "Show all the names and years from the list under the Editors heading.", 'page.section("Editors").find_all("li")'),
    ("read", "pnas", "What impact factor is shown in the summary table near the top?", 'page.find("table").find("tr", "Impact factor")'),
    ("search", "pnas", "Check whether any of my other saved pages mention Linus Pauling.", 'search("Linus Pauling", web=False, ego=False)'),
    ("model", "pnas", "Have the chooser pick which heading on this page is about government safety worries.", 'jev = model.load("jev")\njev.decide("government safety worries", [h.text for h in page.find_all(["h2", "h3"])])["choice"]'),
    ("read", "examples", "Grab every link and its web address from the list under Further Reading.", '[(a.text, a["href"]) for a in page.section("Further Reading").find_all("a")]'),
    ("read", "examples", "Pull out the second paragraph warning against using these sites for real apps.", 'page.find_all("p")[1]'),
    ("search", "examples", "Look up RFC 2606 on the internet to see which domain names it sets aside.", 'search("RFC 2606 reserved domain names", world=False, ego=False)'),
    ("tool", "examples", "Make a reusable helper that lists all the links under any heading on a page.", 'def links_under(page, heading):\n    return page.section(heading).find_all("a")'),
    ("read", "hundred", "Give me the first five headings that come right after the main title.", '[h.text for h in page.find_all("h2")[:5]]'),
    ("read", "hundred", "Count how many paragraphs on this page mention Marcus Aurelius.", 'len([p for p in page.find_all("p") if "Marcus Aurelius" in p.text])'),
    ("model", "hundred", "Let the chooser pick which of the first five books sounds best for everyday life advice.", 'jev = model.load("jev")\njev.decide("everyday life advice", [h.text for h in page.find_all("h2")[:5]])["choice"]'),
    ("save", "hundred", "Save every heading on this page that contains the word History into reading/history_books.md.", 'ego.note("reading/history_books.md", "History books", books=[h.text for h in page.find_all("h2") if "History" in h.text])'),
    ("read", "ginger", "Pull out the five choices in the list under Gingerbread House Base Options.", 'page.section("Gingerbread House Base Options").find_all("li")'),
    ("read", "ginger", "Find out how long a finished gingerbread house lasts from that section on the page.", 'page.section("How Long Does a Gingerbread House Last?")'),
    ("model", "ginger", "Ask the chat assistant to turn the Make-Ahead Schedule section into a day-by-day checklist.", 'chat = model.load("chat")\nchat("Turn this into a day-by-day checklist: " + page.section("Make-Ahead Schedule").text)'),
    ("model", "ginger", "Have the chooser pick the best choice from the Gingerbread House Base Options list for a heavy house.", 'jev = model.load("jev")\njev.decide("a heavy house", [li.text for li in page.section("Gingerbread House Base Options").find_all("li")])["choice"]'),
    ("read", "books", "Show only the books in the numbered list that got a 10/10 score.", '[li for li in page.find("ol").find_all("li") if "10/10" in li.text]'),
    ("search", "books", "Search my own notes to see which of the top five books I already wrote about.", '[search(li.find_all("a")[1].text, world=False, web=False) for li in page.find("ol").find_all("li")[:5]]'),
    ("tool", "books", "Build a shortcut I can use again to get all numbered items from a page.", 'def numbered(page):\n    return page.find("ol").find_all("li")'),
    ("save", "books", "Write the title and author of the top three books into a note at reading/best_three.md.", 'ego.note("reading/best_three.md", "Best three", books=[(li.find_all("a")[1].text, li.find_all("div")[-3].text) for li in page.find("ol").find_all("li")[:3]])'),
    ("read", "academic", "Get the list of parts in a scholarly article under the Scholarly articles heading.", 'page.section("Scholarly articles").find("ul").find_all("li")'),
    ("read", "academic", "How many active academic journals does the second paragraph say exist?", 'page.find_all("p")[1]'),
    ("model", "academic", "Send the Predatory and junk journals section to the assistant and ask for three warning signs.", 'chat = model.load("chat")\nchat("Three warning signs: " + page.section("Predatory and junk journals").text)'),
    ("tool", "academic", "Create a small reusable tool that counts the paragraphs under any heading on a page.", 'def count_paragraphs(page, heading):\n    return len(page.section(heading).find_all("p"))'),
    ("read", "reports", "Get the publisher, license, and impact factor from the top summary table.", '[page.find("table").find("tr", x) for x in ("Publisher", "License", "Impact factor")]'),
    ("read", "reports", "Find what PubMed did in 2026 according to the third paragraph on this page.", 'page.find_all("p")[2]'),
    ("search", "reports", "Look up PLOS One across my saved pages to see where else it appears.", 'search("PLOS One", web=False, ego=False)'),
    ("model", "reports", "Ask the chat model to summarize the Reviewing policy section in one short sentence.", 'chat = model.load("chat")\nchat("In one short sentence: " + page.section("Reviewing policy").text)'),
    ("read", "iccv", "List every row in the table where the conference took place in France or Japan.", '[row for row in table.rows if "France" in row["Location"].text or "Japan" in row["Location"].text]'),
    ("read", "iccv", "Which city hosted the earliest conference shown at the bottom of the table?", "table.rows[-1]"),
    ("model", "iccv", "From the cities in this table, have the chooser pick the warmest one for winter.", 'jev = model.load("jev")\njev.decide("the warmest in winter", [row["Location"].text for row in table.rows])["choice"]'),
    ("save", "iccv", "Save all rows from 2015 onward into a note named travel/recent_iccv.md.", 'ego.note("travel/recent_iccv.md", "Recent ICCV", rows=[row for row in table.rows if row["Year"] >= 2015])'),
    ("read", "arpa", "Find the row for home.arpa and show what it is used for.", '[row for row in table.rows if row["Domain"] == "home.arpa"]'),
    ("read", "arpa", "Show every row in the table where the domain is marked as deprecated.", '[row for row in table.rows if "Deprecated" in row["Domain"].text]'),
    ("search", "arpa", "Look up RFC 8375 on the web to find out why home.arpa was made.", 'search("RFC 8375 home.arpa", world=False, ego=False)'),
    ("tool", "arpa", "Set up a reusable step that looks up any domain in the first column of a table.", 'def look_up(table, domain):\n    return [row for row in table.rows if row["Domain"] == domain]'),
    ("read", "cell", "Find when Benjamin Lewin sold Cell Press to Elsevier in the History section.", 'page.section("History").find("p", string="Elsevier")'),
    ("read", "cell", "Who was editor from 1999 to 2003 according to the list under Editors?", 'page.section("Editors").find("li", string="1999\\u20132003")'),
    ("model", "cell", "Ask the chat assistant to rewrite the Impact factor section in plain everyday words.", 'chat = model.load("chat")\nchat("Rewrite in plain everyday words: " + page.section("Impact factor").text)'),
    ("save", "cell", "Store the current editor and publishing schedule in a note at reading/cell_info.md.", 'ego.note("reading/cell_info.md", "Cell info", editor=page.find("table").find("tr", "Edited by").text, schedule=page.find("table").find("tr", "Frequency").text)'),
    ("read", "aaai", "Show the first five conference years and places from the list under Locations.", 'page.section("Locations").find_all("li")[:5]'),
    ("search", "aaai", "Check my notes to see if I saved anything about NeurIPS from the See also list.", 'search("NeurIPS", world=False, web=False)'),
    ("model", "aaai", "Let the chooser pick the one venue outside North America from the first five Locations.", 'jev = model.load("jev")\njev.decide("outside North America", [li.text for li in page.section("Locations").find_all("li")[:5]])["choice"]'),
    ("tool", "aaai", "Make a small helper I can reuse later to pull the Official website link from a page.", 'def official(page):\n    return page.find("a", string="Official website")'),
]
EITHER.update({
    "Who is listed as the editor in the first table on this page?": ['page.find("table").find("tr", "Edited by").find("td").text'],
    "Which two cities have offices for this journal according to the second paragraph?": ['[a.text for a in page.find_all("p")[1].find_all("a")]'],
    "Save the three links under the See also heading into a note at reading/science_related.md.": ['ego.note("reading/science_related.md", "Science related", links=[li.find("a") for li in page.section("See also").find_all("li")[1:]])'],
    "Show all the names and years from the list under the Editors heading.": ['page.section("Editors").find("ul")'],
    "What impact factor is shown in the summary table near the top?": ['page.find("table").find("tr", "Impact factor").find("td").text'],
    "Have the chooser pick which heading on this page is about government safety worries.": ['jev = model.load("jev")\njev.decide("government safety worries", [h.text for h in page.find_all("h2")])["choice"]', 'jev = model.load("jev")\njev.decide("government safety worries", [h.text for h in page.find_all("h3")])["choice"]', 'jev = model.load("jev")\njev.decide("government safety worries", [h.text for h in page.headings])["choice"]'],
    "Grab every link and its web address from the list under Further Reading.": ['page.section("Further Reading").find_all("a")', '[a["href"] for a in page.section("Further Reading").find_all("a")]'],
    "Make a reusable helper that lists all the links under any heading on a page.": ['def links_under(page, heading):\n    return [a.text for a in page.section(heading).find_all("a")]'],
    "Pull out the five choices in the list under Gingerbread House Base Options.": ['page.section("Gingerbread House Base Options").find("ul")'],
    "Find out how long a finished gingerbread house lasts from that section on the page.": ['page.section("How Long Does a Gingerbread House Last?").find("p")', 'page.section("How Long Does a Gingerbread House Last?").find_all("p")'],
    "Show only the books in the numbered list that got a 10/10 score.": ['[li.find_all("a")[1].text for li in page.find("ol").find_all("li") if "10/10" in li.text]'],
    "Search my own notes to see which of the top five books I already wrote about.": ['search("philosophy books", world=False, web=False)'],
    "Build a shortcut I can use again to get all numbered items from a page.": ['def numbered(page):\n    return [li.text for li in page.find("ol").find_all("li")]', 'def numbered(page):\n    return [li for ol in page.find_all("ol") for li in ol.find_all("li")]'],
    "Write the title and author of the top three books into a note at reading/best_three.md.": ['ego.note("reading/best_three.md", "Best three", books=page.find("ol").find_all("li")[:3])'],
    "Get the list of parts in a scholarly article under the Scholarly articles heading.": ['page.section("Scholarly articles").find("ul")', 'page.section("Scholarly articles").find_all("li")'],
    "Get the publisher, license, and impact factor from the top summary table.": ['[page.find("table").find("tr", x).find("td").text for x in ("Publisher", "License", "Impact factor")]'],
    "Which city hosted the earliest conference shown at the bottom of the table?": ['table.rows[-1]["Location"].text'],
    "Find the row for home.arpa and show what it is used for.": ['[row["Usage / Reference"].text for row in table.rows if row["Domain"] == "home.arpa"]'],
    "Set up a reusable step that looks up any domain in the first column of a table.": ['def look_up(table, domain):\n    return next(row for row in table.rows if row["Domain"] == domain)["Usage / Reference"].text'],
    "Find when Benjamin Lewin sold Cell Press to Elsevier in the History section.": ['page.section("History")', 'page.section("History").find_all("p")'],
    "Who was editor from 1999 to 2003 according to the list under Editors?": ['[li for li in page.section("Editors").find_all("li") if "1999" in li.text]', 'page.section("Editors").find("li", string="1999\\u20132003").find("a").text'],
    "Make a small helper I can reuse later to pull the Official website link from a page.": ['def official(page):\n    return page.find("a", string="Official website")["href"]'],
})
EITHER["Look up RFC 2606 on the internet to see which domain names it sets aside."] = ['search("RFC 2606", world=False, ego=False)']
EITHER["Look up RFC 8375 on the web to find out why home.arpa was made."] = ['search("RFC 8375", world=False, ego=False)', 'search("home.arpa", world=False, ego=False)']
#: What a function written for a wish on this page is tried with, where it takes more than the page or the table itself.
WITH = {"lancet": '"Ranking and impact"', "medical": '"Ophthalmology"', "prize": "2019", "scholar": '"Science"',
        "neurips": '"Locations"', "dinner": '"Slow Cooker Ham"', "numbers": '"Learn more"', "genranks": '"Scopus"', "tenbooks": 'page.find(["h2", "h3"], string="Tao Te Ching")',
        "examples": '"Further Reading"', "academic": '"Predatory and junk journals"', "arpa": '"home.arpa"'}


def _tried(code, name):
    """A call of the function a cell wrote: by its name where the task gave one, else by what its parameters are called."""
    tool = re.search(r"(?m)^def (\w+)\(([^)]*)\)", code)
    if not tool or tool[1] in TRIED:
        return TRIED[tool[1]] if tool else ""
    given = lambda p: "table" if re.search("table|rows", p) else repr(OPENINGS[name][1]) if re.search("url|address|link", p) else "page" if re.search("page|soup|site|doc", p) else WITH.get(name, "")
    return "%s(%s)" % (tool[1], ", ".join(given(p) for p in re.findall(r"(?:^|,)\s*(\w+)(?!\s*=)\b(?=\s*(?:,|:|$))", tool[2])))


def batch(i):
    """0 the tasks that shaped the library, 1 the later ones, 2 those written for the second try, 3 the last test (320, 11)."""
    return (i >= FIRST) + (i >= SECOND) + (i >= THIRD)


#: The same answers in the four designs built on the control (317): columns and rows by name, `section`, `open`, the
#: browser read as its page. By comment; a task not here is answered the same way in both
#: (the second try's tasks are: they were never put to JEV in the four).
FOUR = {
    "all the names in the Publication column": 'table["Publication"]',
    "the h5-index of Science": 'table["Science"]["h5-index"]',
    "publications with an h5-median over 700": '[row["Publication"] for row in table.rows if row["h5-median"] > 700]',
    "the names of the top 5": 'table["Publication"][:5]',
    "which publication is number 10?": 'table.rows[9]["Publication"]',
    "the publication with the highest h5-median": 'max(table.rows, key=lambda row: row["h5-median"])["Publication"]',
    "the names that have Conference in them": '[name for name in table["Publication"] if "Conference" in name]',
    "add up the h5-index of the first ten": 'sum(table["h5-index"][:10])',
    "how many journals are in the table?": 'len(table.rows)',
    "website addresses of the first five journals": '[cell["href"] for cell in table["Website"][:5]]',
    "what is The Lancet?": 'table["The Lancet"]["What it is"]',
    "journals described as weekly": '[row["Journal"] for row in table.rows if "weekly" in row["What it is"]]',
    "the website address of Cell": 'table["Cell"]["Website"]["href"]',
    "names of the journals whose specialty is Oncology": '[row["Name"] for row in table.rows if row["Specialty"] == "Oncology"]',
    "how many journals are in this list?": 'len(table.rows)',
    "who publishes Acimed?": 'table["Acimed"]["Publisher"]',
    "journals that are not in English": '[row["Name"] for row in table.rows if "English" not in row["Language"]]',
    "how many Cardiology journals?": 'len([cell for cell in table["Specialty"] if cell == "Cardiology"])',
    "the first ten names": 'table["Name"][:10]',
    "links of the first three journals": '[cell["href"] for cell in table["Journal"][:3]]',
    "how often does Aliso come out?": 'table["Aliso"]["Publication Frequency"]',
    "journals from a publisher with University in its name": '[row["Journal"] for row in table.rows if "University" in row["Publisher"]]',
    "which area does ARIN cover?": 'table["ARIN"]',
    "the names of all registries": 'table["Registry"]',
    "the registry for Africa": '[row["Registry"] for row in table.rows if "Africa" in row["Area Covered"]]',
    "the rank in Scopus": 'table["Scopus"]["Rank"]',
    "the column names": 'table.columns',
    "the year it was invented": 'table["Invented"]',
    "the average cost of Search": 'table["Search"]["Average"]',
    "the paragraph right after the heading Overview": 'page.section("Overview").find("p")',
    "the paragraph that follows the heading Variants": 'page.section("Variants").find("p")',
    "the first paragraph under the heading Applications": 'page.section("Applications").find("p")',
    "the first paragraph under History": 'page.section("History").find("p")',
    "the heading that comes after Latest version": 'page.find("h2", "Latest version").find_next("h2")',
    "the first heading after Quick Glance at the Recipe": 'page.find("h2", "Quick Glance at the Recipe").find_next("h2")',
    "open the link Trie and list its section headings": 'page.open("Trie").find_all("h2")',
    "go to the Trie article and show its first paragraph about Fredkin": 'page.open("Trie").find("p", "Fredkin")',
    "from the Trie page: the year in the row Invented of its first table": 'page.open("Trie").find("table")["Invented"]',
    "follow the Radix tree link, then its h3 headings": 'page.open("Radix tree").find_all("h3")',
    "open the George Washington museum result and list its h2 headings": '[r for r in found if "George Washing" in r][0].open().find_all("h2")',
    "open the first journal's saved text and read it": 'table.rows[0]["Saved text"].open().text',
    "open the saved text of the third journal": 'table.rows[2]["Saved text"].open().text',
    "how long is the saved text of each of the first three journals?": '[len(cell.open().text) for cell in table["Saved text"][:3]]',
    "open the article on Nature and get its Official website address": 'page.open("Nature").find("a", "Official website")["href"]',
    "official websites of Nature, Science and The Lancet, from their own pages": '[page.open(name).find("a", "Official website")["href"] for name in ["Nature", "Science", "The Lancet"]]',
    "follow Root Zone Registry and list the h2 headings there": 'page.open("Root Zone Registry").find_all("h2")',
    "the Time Zone Database page: its h3 headings": 'page.open("Time Zone Database").find_all("h3")',
    "open the page of the Conference on Neural Information Processing Systems and show its title": 'page.open("Conference on Neural Information Processing Systems").title',
    "search Wikipedia for suffix array": 'site.search("suffix array")',
    "go to the article called Trie": 'site.open("Trie")',
    "search the publications for graph neural networks": 'site.search("graph neural networks")',
    "open the page Storing Textiles": 'site.open("Storing Textiles")',
    "type tiramisu into the recipe search box": 'site.find("Search for a recipe").fill("tiramisu")',
    "find tiramisu: fill in the recipe search and press Submit": 'site.find("Search for a recipe").fill("tiramisu")\nsite.click("Submit")',
    "press every button once": 'for button in site.find_all("button"):\n    button.click()',
    "search for harbour tides": 'site.search("harbour tides")',
    "type Kant into Search books": 'site.find("Search books").fill("Kant")',
    "search this guide for open access": 'site.search("open access")',
    "open Ethical Issues": 'site.open("Ethical Issues")',
    "go to the Root Zone Registry": 'site.open("Root Zone Registry")',
    "open the Release History": 'site.open("Release History")',
    "go to the Root Zone Registry and show the h2 headings of that page": 'site.open("Root Zone Registry")\nsite.find_all("h2")',
    "type DNS in the box Search protocol registries": 'site.find("Search protocol registries").fill("DNS")',
    "go to the article Trie, then search from there for hash table": 'site.open("Trie")\nsite.search("hash table")',
    "save the names of the top 5 as a note, research/top five.md": 'ego.note("research/top five.md", "Top five", names=[name.text for name in table["Publication"][:5]])',
    "keep this table's rows in research/regions.md": 'ego.note("research/regions.md", "Regions", rows=[[cell.text for cell in row] for row in table.rows])',
    # the later tasks
    "the languages in this table": 'table["Language"]',
    "the A-label of the Korean domain": 'table["Korean"]["Domain (A-label)"]',
    "domains whose script is Arabic": '[row["Domain"] for row in table.rows if row["Script"] == "Arabic"]',
    "how many domains are listed?": 'len(table.rows)',
    "which RFC is home.arpa from?": 'table["home.arpa"]',
    "all the domains that refer to RFC 5855": '[row["Domain"] for row in table.rows if "RFC 5855" in row["Usage / Reference"]]',
    "the first five domains": 'table["Domain"][:5]',
    "the last domain in the table": 'table["Domain"][-1]',
    "where was it held in 2015?": 'table["2015"]["Location"]',
    "the years it was in Canada": '[row["Year"] for row in table.rows if "Canada" in row["Country"]]',
    "the first five locations": 'table["Location"][:5]',
    "the acceptance rate in 2024": 'table["2024"]["Acceptance rate"]',
    "the source with the highest percentile": 'max(table.rows, key=lambda row: row["Percentile"])["Source"]',
    "the impact factor": 'table["Impact factor"]',
    "who edits it?": 'table["Edited by"]',
    "the first paragraph under Scope": 'page.section("Scope").find("p")',
    "the paragraph right after the heading Reviewing policy": 'page.section("Reviewing policy").find("p")',
    "the first paragraph under the heading Availability": 'page.section("Availability").find("p")',
    "the heading that comes after Classic stollen": 'page.find("h3", "Classic stollen").find_next("h3")',
    "open the link Science and list its h2 headings": 'page.open("Science").find_all("h2")',
    "go to the Nature Communications article and show its title": 'page.open("Nature Communications").title',
    "open Science Advances and get the publisher from its first table": 'page.open("Science Advances").find("table")["Publisher"]',
    "follow .ARPA Registry and count the rows of its first table": 'len(page.open(".ARPA Registry").find("table").rows)',
    "open the page of the International Conference on Learning Representations and show its title": 'page.open("International Conference on Learning Representations").title',
    "search Wikipedia for quantum entanglement": 'site.search("quantum entanglement")',
    "go to the article Academic journal": 'site.open("Academic journal")',
    "type Ada in the first name box": 'site.find("First name").fill("Ada")',
    "search this guide for repositories": 'site.search("repositories")',
    "go to the OA Books page": 'site.open("OA Books")',
    "type stollen in the box Recipes, restaurants and more": 'site.find("Recipes, restaurants and more").fill("stollen")',
    "type Toa in the search box": 'site.find("Search BIONICLEsector01").fill("Toa")',
    "open the Time Zone Database": 'site.open("Time Zone Database")',
    "go to Number Resources and show the h2 headings of that page": 'site.open("Number Resources")\nsite.find_all("h2")',
    "save the domain names in research/arpa.md": 'ego.note("research/arpa.md", "Domains", names=[name.text for name in table["Domain"]])',
    "keep this table's rows in research/test domains.md": 'ego.note("research/test domains.md", "Test domains", rows=[[cell.text for cell in row] for row in table.rows])',
}

#: A note already in use: the same five earlier cells in each design, on a page no task opens. The find by words is the same
#: line in both: the first pair of notes had one in soup only, and reading was scored on it.
ECCV = W + "European_Conference_on_Computer_Vision"
EARLIER = {
    "soup": ['eccv = soup("%s")\neccv.find("h2", string="Location").find_next("p").text' % ECCV,
             'eccv.find("p", string="biennial").text',
             'soup(eccv.find("a", string="International Conference on Computer Vision")).title',
             'meetings = eccv.find_all("table")[1]\n[row.find_all("td")[2].text for row in meetings.find_all("tr")[1:4]]',
             'wiki = web.browser("%s")\nwiki.fill("Search Wikipedia", "stereo vision")\nwiki.click("Search")' % ECCV],
    "four": ['eccv = soup("%s")\neccv.section("Location").find("p").text' % ECCV,
             'eccv.find("p", string="biennial").text',
             'eccv.open("International Conference on Computer Vision").title',
             'meetings = eccv.find_all("table")[1]\n[row["Location"].text for row in meetings.rows[:3]]',
             'wiki = web.browser("%s")\nwiki.find("Search Wikipedia").fill("stereo vision")\nwiki.click("Search")' % ECCV],
}


def answer(i, style="soup"):
    """A right answer to task i, written in a design."""
    return FOUR.get(TASKS[i][2], TASKS[i][3]) if style == "four" else TASKS[i][3]


# -- the frozen pages and the stand-in browser ---------------------------------------------------------------------------

def freeze():
    """Copy every saved web page and the notes the tasks read. Refused once a copy is there: the control stays put."""
    import shutil
    from urllib.parse import quote
    from urllib.request import urlopen
    if PAGES.exists():
        raise SystemExit("already frozen: %s. A new copy is a new control; delete it yourself if that is meant." % PAGES)
    get = lambda path: json.load(urlopen("http://127.0.0.1:8797" + path, timeout=60))
    held = [u for u in get("/pages")["urls"] if not u.startswith(("tool:", "code:", "vault:"))]
    maps = {}
    for u in held:
        got = get("/page_map?lines=1&url=" + quote(u, safe=""))
        for cid in got["chunks"]:
            if not got["lines"].get(cid):
                got["lines"][cid] = get("/chunk/" + quote(cid, safe="")).get("lines") or []
        maps[u] = {"chunks": got["chunks"], "lines": got["lines"]}
    index = (VAULT / INDEX).read_text(encoding="utf-8")
    for name in [INDEX, *{m + ".md" for m in re.findall(r"\[\[(domvec/chunks/[\w.-]+)", index)}]:
        to = NOTES / name
        to.parent.mkdir(parents=True, exist_ok=True)
        shutil.copyfile(VAULT / name, to)
    OUT.mkdir(parents=True, exist_ok=True)
    PAGES.write_bytes(gzip.compress(json.dumps(maps, ensure_ascii=False).encode("utf-8")))
    print("%d pages, %.1f MB; %d notes" % (len(maps), PAGES.stat().st_size / 1e6, len(list(NOTES.rglob("*.md")))))


def thinned(maps, seed):
    """The same pages with a quarter of their paragraphs, list items and table rows gone (321): what is read by luck, or by
    a number that happened to fit, comes out wrong on them. Rows with table headings stay."""
    from zlib import crc32
    out = {}
    for u, m in maps.items():
        lines = [l for ls in m["lines"].values() for l in ls if "|" in str(l.get("key"))]
        part = lambda l: re.match(r"(.*/(?:p|li|tr)(?:\[\d+\])?)(?:/|$)", l["key"].split("|")[1])
        head = {part(l).group(1) for l in lines if part(l) and re.search(r"/th(\[|/|$)", l["key"].split("|")[1])}
        gone = {p for l in lines if part(l) and (p := part(l).group(1)) not in head and crc32(("%d %s %s" % (seed, u, p)).encode()) % 4 == 0}
        out[u] = {**m, "lines": {c: [l for l in ls if "|" not in str(l.get("key")) or not part(l) or part(l).group(1) not in gone] for c, ls in m["lines"].items()}}
    return out


class World:
    """The library over the frozen pages. `did` is what a cell pressed, typed and saved."""

    def __init__(self):
        import __main__
        from .. import fence_api as f
        self.f, self.maps, self.did, self.at, self.kept = f, json.loads(gzip.decompress(PAGES.read_bytes())), [], {}, {}
        self.whole, self.asked = False, []   # a task of the whole harness: what it searched, and what it asked of which model
        if os.environ.get("DOMVEC_THINNED"):
            self.maps = thinned(self.maps, int(os.environ["DOMVEC_THINNED"]))
        self.chunk = {cid: (u, lines) for u, m in self.maps.items() for cid, lines in m["lines"].items()}

        def inside(path):
            p = (NOTES / str(path).lstrip("/")).resolve()
            if NOTES.resolve() not in p.parents:
                raise PermissionError("outside the vault: %s" % path)
            return p
        self.vault = type("Vault", (), {
            "root": NOTES, "here": NOTES, "_at": staticmethod(lambda p, writing=False: inside(p)),
            "read": staticmethod(lambda p: inside(p).read_text(encoding="utf-8")), "write": staticmethod(self._write),
            "glob": staticmethod(lambda pattern: sorted(p.relative_to(NOTES).as_posix() for p in NOTES.rglob("*.md")))})
        __main__.Vault = self.vault
        self.names = f.connect("http://127.0.0.1:0")
        f._domvec_get, f._domvec_live = self._get, self._live
        f._TOOLS = type("Tools", (), {"call": staticmethod(self._call)})
        f.Database = type("Database", (), {"cypher": staticmethod(lambda q: []), "search": staticmethod(self._search)})
        f.Browser = f.browser = f._NamedBrowser("", "browser")
        if DRESS:  # 320, 10: another style's names, for that style's runs alone
            from . import cell_styles
            cell_styles.dress(f)
        self._others()
        self.names.pop("print", None)
        self.names.update(Database=f.Database, browser=f.Browser, Browser=f.Browser, soup=self._soup, Vault=self.vault, vault=self.vault, _page=self._soup, open=self._open)

    def _others(self):
        """The web, the other models and the other notebook, at the calls that reach them: each is noted, and answers from the frozen pages."""
        import functools
        from .. import fence_model
        f, web = self.f, getattr(self.f._World.web, "__wrapped__", self.f._World.web)

        @functools.wraps(web)
        def searched(scope, query, k=5):
            self.asked.append(["search", "web", _norm(query)])
            return web(scope, query, k)
        f._World.web = searched
        f.model = self.names["model"] = fence_model._Library(self._model)

        def ask(nb, name="", call=None):
            made = {"index": [{c: str(row[c].text if hasattr(row[c], "text") else row[c]) for c in t.columns} for t in [self._soup(INDEX).find_all("table")[-1]] for row in t.rows], "short": _short}
            if "journals" not in nb._title.lower():
                raise NameError("no notebook is called %s" % nb._title)
            if not name:
                return {"note": INDEX, "names": sorted(made), "calls": {"short": "name"}}
            if f.STILL[0]:
                raise AttributeError(name)
            if name not in made:
                raise NameError("%s makes no `%s`. It has: %s" % (INDEX, name, ", ".join(sorted(made))))
            if name == "short" and call is None:
                return {"calls": True, "doc": _short.__doc__}
            a, k = f._unpacked(call) if call else ((), {})
            return {"value": f._packed(made[name](*a, **k) if call else made[name])}
        f._Notebook._ask = ask

    def _model(self, role, state="", questions=None, prompt="", system="", **_):
        """The chat model says that it was asked; JEV takes the option whose own words the text holds, else the last."""
        if questions is None:
            self.asked.append(["ask", role, _norm("%s %s" % (system, prompt))])
            return {"ok": True, "value": {"prose": "the chat model says so", "code": []}}
        q, stems = questions["q"], lambda s: {w[:5] for w in re.findall(r"\w{4,}", str(s).lower())} - {"about", "somet", "else", "other", "which", "best", "optio", "fits"}
        self.asked.append(["decide", role, _norm(state)])
        yes = {o: len(stems(o + " " + (q["instructions"] if o.lower() in ("yes", "true", "keep") else "")) & stems(state)) * (not re.match(r"(?i)(not?|other)\b", o)) for o in q["criteria"]}
        choice = max(yes, key=yes.get) if any(yes.values()) else list(yes)[-1]
        return {"ok": True, "value": {"answers": {"q": {"choice": choice, "confidence": 1.0, "options": {o: float(o == choice) for o in yes}}}}}

    def _soup(self, x):
        url = self.f._url(x)
        if url not in self.kept:
            self.kept[url] = self.f.soup(x)
        return self.kept[url]

    def _write(self, path, text):
        self.did.append(("save", str(path).lstrip("/"), str(text)))
        return path

    def _open(self, path, mode="r", *_, **__):
        """A cell runs in its note's folder, so a plain open() writes a note there."""
        # shortcut: the note stands at the top of the vault, so its folder is the vault's
        if not set("wax") & set(mode):
            return open(self.vault._at(path), encoding="utf-8")
        import io
        did, path = self.did, re.sub(r"^[./]+", "", str(path))

        class Saved(io.StringIO):
            def close(self):
                if not self.closed:
                    did.append(("save", path, self.getvalue()))
                super().close()
        return Saved()

    def _get(self, path, missing=None):
        q = {k: v[0] for k, v in parse_qs(urlparse(path).query).items()}
        if path.startswith("/pages"):
            return {"urls": [u for u in self.maps if q.get("contains", "") in u]}
        if path.startswith("/page_map"):
            if self.whole and q["url"].startswith(DDG) and q["url"] not in self.maps:   # any search of the web gives the frozen results nearest to it
                said = set(re.findall(r"\w{4,}", unquote(q["url"][len(DDG):].replace("+", " ")).lower()))
                return self.maps[max((u for u in self.maps if u.startswith(DDG)), key=lambda u: len(said & set(re.findall(r"\w{4,}", u))))]
            return self.maps.get(q["url"], missing)
        if path.startswith("/chunk/"):
            u, lines = self.chunk.get(unquote(path[7:]), ("", []))
            return {"url": u, "cid": unquote(path[7:]), "lines": lines, "xpath": lines[0]["key"].split("|")[1] if lines else ""}
        return missing

    def _search(self, query, k=5, where=""):
        self.asked.append(["search", {"pages": "world"}.get(where, where or "all"), _norm(query)])
        want = set(_norm(query).split())
        rank = sorted(self.chunk, key=lambda c: -len(want & set(_norm(" ".join(str(l.get("text")) for l in self.chunk[c][1])).split())))
        return [{"cid": c, "url": self.chunk[c][0], "text": ""} for c in rank[:k]]

    def _lines(self, url):
        m = self.maps.get(url) or {"chunks": {}, "lines": {}}
        return [l for cid in self.f._top_down(m["chunks"], m["lines"]) for l in m["lines"].get(cid) or [] if "|" in str(l.get("key"))]

    def _live(self, ask, timeout=20, browser=None):
        if isinstance(browser, self.f._NamedBrowser):
            return browser._live(ask, timeout)
        name = (ask.get("browser") or {}).get("name", "browser")
        if "go" in ask:
            self.at[name] = ask["go"]
        elif "act" in ask:
            a = ask["act"]
            line = next((l for l in self._lines(a["address"].split("|")[0]) if l.get("key") == a["address"]), None)
            if line is None:
                return {"ok": False, "error": "no such address"}
            text, link = str(line["text"]), self.f._LINK.search(str(line["text"]))
            if a.get("value") is not None:
                self.did.append(("type", _norm(self.f._plain(text)), _norm(a["value"])))
            elif link and not link.group(2).startswith(("javascript:", "#")):
                self.at[name] = self.f._href(self.at.get(name) or a["address"].split("|")[0], link.group(2))
            else:
                self.did.append(("press", a["address"].split("|")[1], _norm(self.f._plain(text))))
        return {"ok": True, "url": self.at.get(name, "")}

    def _call(self, spec, url=""):
        """The control a label names: said exactly first, then beginning with it, then holding it."""
        said, value = _norm(spec["browser"].get("click", "")), spec["browser"].get("value")
        rows = []
        for l in self._lines(url):
            text, tag = str(l.get("text") or ""), re.sub(r"\[\d+\]$", "", str(l["key"]).split("|")[1].split("/text()")[0].rsplit("/", 1)[-1])
            links = self.f._LINK.findall(text) if value is None else []
            rows += [(_norm(words), {"go": self.f._href(url, to)}) for words, to in links if not to.startswith(("javascript:", "#"))]
            if (l.get("control") and not links) if value is None else tag in ("input", "textarea", "select") and "[ ]" in text:
                rows.append((_norm(self.f._plain(text)), {"act": {"address": l["key"], "value": value}}, "[ ]" in text))
        if value is None:  # as the app does (tool_cells.control_named): a button or link before a field of the same words
            rows.sort(key=lambda r: len(r) > 2 and r[2])
        for fits in (str.__eq__, str.startswith, str.__contains__):
            hit = next((r[1] for r in rows if said and fits(r[0], said)), None)
            if hit:
                return {"asks": [hit]}
        return {"asks": [], "summary": "no control on this page says %r" % spec["browser"].get("click")}

    def opened(self, name):
        """The opening cell, what it showed, and the names it left."""
        kind, address, *which = OPENINGS[name]
        code = {"page": "page = soup(%r)\npage.title" % address, "results": "found = world.web(%r)\nfound[:2]" % address, "site": "site = web.browser(%r)\nsite" % address,
                "table": "table = soup(%r).find_all(\"table\")[%s]\ntable" % (address, *(which or [0]))}[kind]
        self.did, self.at = [], {}
        self.f.web.browsers.clear()
        ns = dict(self.names)
        _run(code.rsplit("\n", 1)[0], ns)
        if kind == "site":
            shows = "<browser site: %s>" % address
        elif kind == "table":
            shows = "\n".join(l[:220] for l in ns["table"].md.split("\n")[:4])
        else:
            shows = ns["page"].title if kind == "page" else "\n".join(l[:160] for l in ns["found"][0].md.split("\n")[:3])
        if DRESS == "verbs":
            from . import cell_styles
            ns.update(cell_styles.verbs(self.f, ns, self._soup))
        return code, shows, ns

    def run(self, name, code):
        """What a cell gives, does and ends at."""
        _, _, ns = self.opened(name)
        self.f._missed.clear()
        self.asked = []
        if self.whole:
            code += "\n" + _tried(code, name)
        value, printed = _run(code, ns)
        return {"views": _views(value, printed), "did": [d if d[0] != "save" else ("save", d[1], _norm(d[2])) for d in self.did],
                "asked": list(self.asked), "at": self.at.get(getattr(self.f.web._now, "name", ""), "")}  # where the browser used last is, whatever the cell calls it


def _short(name):
    """A name without what stands in front of it."""
    return re.sub(r"^(The|Conference on) ", "", str(name))


def _run(code, ns):
    import ast
    import contextlib
    import io
    import linecache
    linecache.cache["cell"] = (len(code), None, code.splitlines(keepends=True), "cell")  # `site = web.browser(...)` reads its own line
    tree, out = ast.parse(code), io.StringIO()
    if tree.body and isinstance(tree.body[-1], ast.Assign) and isinstance(tree.body[-1].targets[0], ast.Name):
        tree.body.append(ast.parse(tree.body[-1].targets[0].id).body[0])
    last = tree.body.pop() if tree.body and isinstance(tree.body[-1], ast.Expr) else None
    with contextlib.redirect_stdout(out):
        exec(compile(tree, "cell", "exec"), ns)
        value = eval(compile(ast.Expression(last.value), "cell", "eval"), ns) if last is not None else None
    return value, [l for l in out.getvalue().splitlines() if l.strip()]


def _views(value, printed):
    """What a reader sees, as words and, where all of it is links, as addresses: either answers "the links that ..."."""
    from ..fence_api import Tag

    def lines(v, how):
        if v is None:
            return []
        if isinstance(v, Tag):
            return [str(v.get("href") if how == "href" else v.text).replace("\n", " ")]
        if isinstance(v, dict):
            return [" ".join(x for y in kv for x in lines(y, how)) for kv in v.items()]
        if isinstance(v, (list, set, tuple)) or hasattr(v, "__next__"):
            return [x for y in v for x in ([" ".join(lines(y, how))] if isinstance(y, (list, tuple)) else lines(y, how))]
        return [str(v).replace("\n", " ")]
    value = list(value) if hasattr(value, "__next__") else value
    tags = [v for v in (value if isinstance(value, (list, tuple)) else [value]) if isinstance(v, Tag)]
    out = [printed + lines(value, "text")]
    return out + ([printed + lines(value, "href")] if tags and all(t.get("href") for t in tags) else [])


def _same(got, want):
    if not any("http" in str(w) for w in want):  # a printed link is its words
        got = [re.sub(r"https?://[^\s)]+", "", str(g)) for g in got]
    got, want = [_norm(x) for x in got if _norm(x)], [_norm(x) for x in want if _norm(x)]
    if not got or not want:
        return got == want
    joined = " ".join(got)
    if len(want) == 1:
        if len(got) > 2 and len(want[0]) <= 80:  # a whole column is not the one name in it
            return False
        if len(want[0]) > 80:  # long words: their opening, wherever the cell cut them, and not a whole page around them
            return want[0][:60] in joined and len(joined) < len(want[0]) * 1.5 + 200
        return bool(re.search(r"(?<!\w)%s(?!\w)" % re.escape(want[0]), joined)) and len(joined) < len(want[0]) + 60
    if all(w in joined for w in want) and len(joined) < sum(map(len, want)) * 1.3 + 40:  # however its lines are cut
        return True
    return all(any(w in g for g in got) for w in set(want)) and len(got) <= len(want) * 1.1 + 1 and len(joined) < sum(map(len, want)) * 1.6 + 80


def _asked(got, want):
    """The same places searched for the same words, the same models asked about the same text. How it is put is free."""
    words = lambda s: {w[:5].rstrip("s") for w in re.findall(r"\w{4,}", s)}
    left, need = [a for a in got["asked"] if a[0] == "search"], [a for a in want["asked"] if a[0] == "search"]
    told = lambda x: [a for a in x["asked"] if a[0] == "ask"]
    if told(want) or told(got):   # one prompt with all of it, or one for each: a model's prompts are read together
        if len({a[1] for a in told(want) + told(got)}) != 1 or len(told(got)) < len(told(want)) or not told(want):
            return False
        left, need = left + [["ask", "", " ".join(a[2] for a in told(got))]], need + [["ask", "", " ".join(a[2] for a in told(want))]]
    for kind, where, said in need:
        need = words(said) - words("sentence explain translate into about this what journal question")
        hit = next((a for a in left if a[:2] == [kind, where] and len(need & words(a[2])) >= 0.7 * len(need)), None)
        if hit is None:
            return False
        left.remove(hit)
    return not left and any(a[0] == "decide" for a in got["asked"]) == any(a[0] == "decide" for a in want["asked"])


def right(family, got, want):
    return any(_right(family, got, w) for w in [want, *want.get("either", [])])


def _right(family, got, want):
    if want.get("whole"):
        if not _asked(got, want):
            return False
        if family == "search" and want["gold"].startswith("search"):   # what it finds depends on how the words were put; how many it was to be does not
            return bool(got["views"][0]) and (len(got["views"][0]) == len(want["views"][0]) or "k 3" not in want["gold"])
        if family == "search" and "k 3" not in want["gold"] and any(set(g) <= set(w) for g in got["views"] if g for w in want["views"]):
            return True   # how many results are asked for is free where the comment says nothing of it
        if family == "model" and any(a[0] == "decide" for a in want["asked"]):   # the whole verdict was shown: its choice is the answer
            got = dict(got, views=got["views"] + [[str(v)[7:] for v in view if str(v).startswith("choice ")] for view in got["views"]])
        elif family == "model":
            return len(got["views"][0]) >= len(want["views"][0]) and all("chat model" in v for v in got["views"][0])
    if family == "save":
        a, b = ([d for d in x["did"] if d[0] == "save"] for x in (got, want))
        words = set(re.findall(r"\b(?![0-9a-f]{12}\b)\w{4,}", b[0][2])) - set(re.findall(r"\w{4,}", want["gold"] + " python"))  # what the page said, not what the answer typed nor the note's own mark
        return len(a) == 1 and a[0][1] == b[0][1] and len(words & set(a[0][2].split())) > 0.8 * len(words)
    if family == "act":
        first = "first" in want.get("comment", "")  # two buttons may say the same: which one matters when the comment says so
        steps = lambda x: [d if d[0] != "press" else (d[2], d[1] if first else "") for d in x["did"]]
        if steps(got) != steps(want) or got["at"].split("#")[0] != want["at"].split("#")[0]:
            return False
        if want["quiet"]:
            return True
    return any(_same(g, w) for g in got["views"] for w in want["views"])


# -- scoring, in a process of its own ------------------------------------------------------------------------------------

def _wanted(world, task):
    family, name, comment, gold = task
    world.whole = TASKS.index(task) >= FOURTH
    first, *either = [dict(world.run(name, g), comment=comment, gold=_norm(g), quiet="h2" not in g, whole=world.whole) for g in [gold, *EITHER.get(comment, [])]]
    return dict(first, either=either)  # what a press gives back is no answer; what it did is


def _score():
    rows = json.load(sys.stdin)
    world, wants = World(), {}
    print(json.dumps("ready"), flush=True)
    for i, (t, reply) in rows:
        for code in reply if isinstance(reply, list) else _cells(reply):  # right if any reading of the reply is; else the last reading says why
            sees = key = hint = ""  # what a reader would see of it: a chooser is shown this, never `right` or `why`
            why, seen = unsafe(re.sub(r"(?<![\w.])open\(", "_open(", code)) or ("" if code else "nothing written"), ""
            error = why  # what the note would say under it; from here on `why` may be a grade
            if not why:
                try:
                    if t not in wants:
                        wants[t] = _wanted(world, TASKS[t])
                    world.whole = t >= FOURTH
                    got = world.run(TASKS[t][1], code)
                    seen = " / ".join(got["views"][0])[:160] + "".join(" {%s}" % " ".join(d)[:60] for d in got["did"])
                    sees, key = _sees(got, OPENINGS[TASKS[t][1]][1]), hashlib.sha256(json.dumps(got).encode()).hexdigest()[:16]
                    hint = "" if sees else world.f._why()
                    why = "" if right(TASKS[t][0], got, wants[t]) else "wrong answer" if seen.strip() else "shows nothing"
                except Exception as e:  # noqa: BLE001 -- a reply may fail in any way
                    why = "%s: %s" % (type(e).__name__, str(e)[:140])
                    error, hint = "%s: %s" % (type(e).__name__, str(e)[:400]), world.f._why(e)
            if not why:
                break
        print(json.dumps({"i": i, "right": not why, "why": why, "shows": seen, "sees": sees, "key": key, "error": error, "hint": hint}), flush=True)


def _sees(got, opening):
    """What a cell shows and does, in words."""
    did = {"type": 'types "{2}" in {1}', "press": "presses {2}", "save": "saves {1}: {2}"}
    moved = got["at"] and got["at"].split("#")[0] != opening.split("#")[0]
    return " ".join(filter(None, [" / ".join(got["views"][0])[:300], *("{%s}" % did[d[0]].format(*d)[:200] for d in got["did"]), moved and "{opens %s}" % got["at"]]))


def _cells(reply):
    """The ways to read a reply as a cell. A chat reply: each code block, and all of them as one. Plain typing: up to
    the second comment, where a model may begin its own next wish, and the whole. BeautifulSoup and requests stand
    for our soup, which is what the model means by them."""
    blocks = re.findall(r"```(?:python|py)?[ \t]*\n(.*?)(?:```|$)", reply, re.S)
    out = blocks + ["\n".join(blocks)] if blocks else [code_of(reply), reply.split("```")[0]]
    return list(dict.fromkeys(_ours(c).strip() for c in out))


def _ours(code):
    code = re.sub(r"(?m)^[ \t]*(?:from|import)[ \t]+(?:bs4|requests)\b.*$", "", code)
    code = re.sub(r"requests\.get\(([^()]*)\)(?:\.(?:text|content))?", r"\1", code)
    code = re.sub(r"\b(\w+)\.(?:text|content)(?=,\s*[\"'](?:html|lxml))", r"\1", code)
    return re.sub(r"(?:\bbs4\.)?BeautifulSoup\(([^()]*?)(?:,\s*(?:features=)?[\"'](?:html|html\.parser|lxml|html5lib)[\"'])?\)", r"_page(\1)", code)


def score_apart(rows, patience=25, workers=3):
    """(task number, reply) scored in processes of their own, begun again past a reply that hangs."""
    import threading
    from concurrent.futures import ThreadPoolExecutor

    def share(left):
        out = {}
        while left:
            p = subprocess.Popen([sys.executable, "-X", "utf8", "-m", "domvec.analytics.soup_control", "--score"], stdin=subprocess.PIPE,
                                 stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True, encoding="utf-8")
            p.stdin.write(json.dumps(left)); p.stdin.close()
            ready, n = False, 0
            while n < len(left):
                t = threading.Timer(patience * (1 if ready else 3), p.kill); t.start()
                line = p.stdout.readline(); t.cancel()
                if not line:
                    break
                got = json.loads(line)
                if got == "ready":
                    ready = True
                else:
                    out[got["i"]] = got; n += 1
            p.kill()
            if not ready:
                raise RuntimeError("the frozen pages did not load:\n" + p.stderr.read()[-800:])
            if n < len(left):
                out[left[n][0]] = {"i": left[n][0], "right": False, "why": "did not finish", "shows": "", "sees": "", "key": "", "error": "did not finish", "hint": ""}; n += 1
            left = left[n:]
        return out
    rows = list(enumerate(rows))
    size = -(-len(rows) // workers)
    with ThreadPoolExecutor(workers) as pool:  # a task's rows stay together: its right answer is worked out once
        rows.sort(key=lambda r: r[1][0])
        got = {k: v for part in pool.map(share, [rows[i:i + size] for i in range(0, len(rows), size)]) for k, v in part.items()}
    return [got[i] for i in range(len(got))]


def check(show=False, style="soup"):
    """The right answers all score; planted wrong ones, and the next task's right answer, do not."""
    n = len(TASKS)
    assert set(FOUR) <= {t[2] for t in TASKS}
    assert n >= 100 and len({t[2] for t in TASKS}) >= 0.95 * n, n
    wrong = ["1 / 0", "page.text", "'Nature'", "x = 7", "site.click('Search')", "open('research/lancet.md', 'w').write('nothing the page says')"]
    rows = [(i, answer(i, style)) for i in range(n)] + [(i, answer((i + 1) % n, style)) for i in range(n)] + [(i, w) for w in wrong for i in range(n)]
    got = score_apart(rows)
    gold, swapped, bad = got[:n], got[n:2 * n], got[2 * n:]
    if show:
        for t, g in zip(TASKS, gold):
            print("%-5s %-10s %-62s %s" % (t[0], t[1], t[2][:62], g["shows"][:110]))
    for t, g in zip(TASKS, gold):
        if not g["right"]:
            print("RIGHT ANSWER FAILS", t[:3], g["why"], g["shows"][:120])
    for i, g in enumerate(swapped):
        if g["right"]:
            print("ANOTHER TASK'S ANSWER SCORES", TASKS[i][:3], "<-", TASKS[(i + 1) % n][2], g["shows"][:100])
    for i, g in enumerate(bad):
        if g["right"]:
            print("PLANTED WRONG ONE SCORES", TASKS[i % n][:3], wrong[i // n])
    print("right answers %d of %d; next task's %d; planted wrong %d of %d" % (sum(g["right"] for g in gold), n, sum(g["right"] for g in swapped), sum(g["right"] for g in bad), len(bad)))
    return all(g["right"] for g in gold) and not any(g["right"] for g in swapped + bad)


# -- the models ----------------------------------------------------------------------------------------------------------

def notebook(world, name, comment, earlier=""):
    code, shows, _ = world.opened(name)
    return earlier + "```python\n%s\n```\n%s\n\n```python\n# %s\n" % (code, shows, comment)


def earlier(world, style):
    """The note above the opening cell: a design's four earlier cells, run, each with what it showed."""
    ns, out = dict(world.names), ""
    world.did, world.at = [], {}
    for code in EARLIER[style]:
        value, _ = _run(code, ns)
        shows = {"ok": True} if isinstance(value, dict) else value
        out += "```python\n%s\n```\n%s\n\n" % (code, shows)
    assert [d[0] for d in world.did] == ["type", "press"], world.did
    return out


def _load(file, layers, ctx=2048):
    from llama_cpp import Llama
    from .. import models
    path = models.find(file) or next((Path.home() / ".cache" / "huggingface" / "hub").glob("models--*/snapshots/*/" + file), None)
    if path is None:
        raise FileNotFoundError(file)
    return Llama(model_path=str(path), n_ctx=ctx, n_gpu_layers=layers, n_threads=4, verbose=False, seed=0)


def write(role, layers, styles=("",), among=None):
    """A model's cells: under the opening cell alone, or (a design's name) in a note that already uses that design."""
    world, llm = World(), _load(MODELS[role], layers)
    above = {s: earlier(world, s) if s else "" for s in styles}
    out = {"model": MODELS[role], "pages": hashlib.sha256(PAGES.read_bytes()).hexdigest()[:12], "arms": {}}
    for style, arm in ((s, a) for s in styles for a in ("cell", "ask")):
        rows, t0 = [], time.time()
        for i in range(len(TASKS)) if among is None else among:
            rows.append({"task": i, **_reply(llm, arm, notebook(world, TASKS[i][1], TASKS[i][2], above[style]))})
        arm = " ".join(filter(None, [style and "note in " + style, arm]))
        out["arms"][arm] = {"rows": rows, "seconds": round(time.time() - t0, 1)}
        print("%s %s: %d replies in %.0f s" % (role, arm, len(rows), time.time() - t0), flush=True)
    llm.close()
    return out


def _reply(llm, arm, text, temperature=0.0):
    if arm == "cell":
        got = llm.create_completion(text, max_tokens=200, temperature=temperature, seed=0, stop=["```", "\n\n\n"])
        reply = got["choices"][0]["text"]
    else:
        got = llm.create_chat_completion([{"role": "user", "content": text + "```\n\nFinish the last cell."}], max_tokens=260, temperature=temperature, seed=0)
        reply = got["choices"][0]["message"]["content"] or ""
    return {"reply": reply, "tokens": got["usage"]["completion_tokens"]}


#: What a second try sees under the cell that stopped, as a note shows it. "blind" is the control: that it was tried, no more.
AFTER = {"blind": lambda got: "", "error": lambda got: got["error"], "error and why": lambda got: " ".join(filter(None, [got["error"], got["hint"]]))}


def second(role, layers, among, ways=tuple(AFTER)):
    """Each reply that stopped or showed nothing, tried once more. The note holds the cell, what it said, and the same
    comment again; the model is told nothing else, and nothing about right or wrong."""
    first = json.loads((OUT / (role + ".earlier.json")).read_text(encoding="utf-8"))["arms"]
    said = [(a, r["task"], [c for c in _cells(r["reply"]) if c] or [""]) for a in first for r in first[a]["rows"] if r["task"] in among]
    flat = [(n, c) for n, (_, _, cells) in enumerate(said) for c in cells]
    got = list(zip(flat, score_apart([(said[n][1], [c]) for n, c in flat])))
    ran = {n for (n, _), g in got if g["sees"]}
    stopped = {n: (c, dict(g, cell=c)) for (n, c), g in reversed(got) if n not in ran}  # its first reading
    world, llm = World(), _load(MODELS[role], layers, 4096)
    above = {s: earlier(world, s) for s in EARLIER}
    out = {"model": MODELS[role], "arms": {}}
    for way in ways:
        for arm in first:
            rows, t0, (_, _, style, how) = [], time.time(), arm.split()
            for n in sorted(stopped):
                if said[n][0] != arm:
                    continue
                (cell, g), i = stopped[n], said[n][1]
                text = notebook(world, TASKS[i][1], TASKS[i][2], above[style])
                cell = cell.replace("_page(", "soup(")  # the name the reader knows
                text += "%s\n```\n%s\n\n```python\n# %s\n" % (cell, AFTER[way](g).replace("_page(", "soup("), TASKS[i][2])
                got = _reply(llm, how, text)
                again = cell and g["cell"] in _cells(got["reply"])
                if again:  # the same cell once more is no second try: let it vary, in every way alike
                    got = _reply(llm, how, text, 0.8)
                rows.append({"task": i, "after": cell, "said": AFTER[way](g), "again": bool(again), **got})
            out["arms"]["%s, %s" % (arm, way)] = {"rows": rows, "seconds": round(time.time() - t0, 1)}
            print("second try, %s, %s: %d in %.0f s" % (arm, way, len(rows), time.time() - t0), flush=True)
    llm.close()
    return out


def grade(file, into=None):
    out = json.loads(file.read_text(encoding="utf-8"))
    rows = [r for arm in out["arms"].values() for r in arm["rows"]]
    for r, s in zip(rows, score_apart([(r["task"], r["reply"]) for r in rows]), strict=True):
        r.update(right=s["right"], why=s["why"], shows=s["shows"])
    (into or file).write_text(json.dumps(out, indent=1, ensure_ascii=False), encoding="utf-8")


def luck(rows, seeds=(1, 2, 3)):
    """Replies that were right, tried on thinned pages: {row: (times the right answer changed there, times the reply went with it)}."""
    tasks = sorted({t for t, _ in rows})
    before = {t: s["key"] for t, s in zip(tasks, score_apart([(t, TASKS[t][3]) for t in tasks]))}
    out = {i: [0, 0] for i in range(len(rows))}
    for seed in seeds:
        os.environ["DOMVEC_THINNED"] = str(seed)  # read by the scoring processes
        try:
            got = score_apart([(t, TASKS[t][3]) for t in tasks] + list(rows))
        finally:
            del os.environ["DOMVEC_THINNED"]
        moved = {t for t, s in zip(tasks, got) if s["right"] and s["shows"].strip() and s["key"] != before[t]}  # it still has an answer there, and another one
        for i, (t, _) in enumerate(rows):
            if t in moved:
                out[i][0] += 1
                out[i][1] += got[len(tasks) + i]["right"]
    return out


def lucky(file, arm):
    """The right replies of one arm on thinned pages; the control is each answer typed in as it was, which cannot follow the page."""
    rows = [(r["task"], r["reply"]) for r in json.loads(Path(file).read_text(encoding="utf-8"))["arms"][arm]["rows"] if r["right"]]
    world = World()
    typed = [(t, "print(%r)" % "\n".join(world.run(TASKS[t][1], TASKS[t][3])["views"][0])) for t, _ in rows if TASKS[t][0] not in ("act", "save")]
    typed = [x for x, s in zip(typed, score_apart(typed)) if s["right"]]
    got = luck(rows + typed)
    for name, part in (("right replies", range(len(rows))), ("answers typed in", range(len(rows), len(got)))):
        tried = [i for i in part if got[i][0]]
        lost = [i for i in tried if got[i][1] < got[i][0]]
        print("%s: %d; on a thinned page %d have another answer, and %d do not follow it" % (name, len(part), len(tried), len(lost)))
        for i in lost if part.start == 0 else ():
            print("  %d %s | %s" % (rows[i][0], TASKS[rows[i][0]][2], rows[i][1].strip()[:140].replace("\n", " // ")))


def _others(i, k=5, style="soup"):
    """Five other tasks' right answers, from the same opening first, then the same family: near misses, not nonsense."""
    family, name, _, gold = TASKS[i]
    kind = OPENINGS[name][0]
    order = sorted((j for j in range(len(TASKS)) if batch(j) == batch(i) and TASKS[j][3] != gold and answer(j, style) != answer(i, style)), key=lambda j: (TASKS[j][1] != name, OPENINGS[TASKS[j][1]][0] != kind, TASKS[j][0] != family, (j * 7919 + i) % 1009))
    out = []
    for j in order:
        if answer(j, style) not in out:
            out.append(answer(j, style))
    return out[:k]


def controls(world, url):
    """Everything on a page that can be pressed or typed in, once each, by its words."""
    seen = {}
    for l in world._lines(url):
        text = str(l.get("text") or "")
        if l.get("control") or world.f._LINK.search(text):
            label = " ".join(world.f._plain(text).split())[:60]
            if label:
                seen.setdefault(_norm(label), label)
    return seen


def _ask(llm, state, question, options):
    from .. import models
    return models.run_jev(state, {"q": {"type": "choice", "instructions": question, "criteria": options}}, llm=llm).value["answers"]["q"]


def tries(replies):
    """The different things a task's replies do: [{cell, sees, by}], from [(who wrote it, cell, its score)]. Cells that do the
    same are one, by its shortest; a cell that stops or shows nothing is none. Whether one is right is never read here."""
    out = {}
    for who, cell, got in replies:
        if got["sees"]:
            one = out.setdefault(got["key"], {"cell": cell, "sees": got["sees"], "by": []})
            one["by"] += [who] * (who not in one["by"])
            one["cell"] = min(one["cell"], cell, key=len)
    return list(out.values())


def pick(layers, role="chat", among=None, more=None):
    """JEV chooses among a model's four replies to each task, and, with `more`, that file's second tries of one way. Beside it: the first cell that runs (the best way of asking
    first), what most replies do, and a blind choice. A pick is one cell, graded alone."""
    import random
    from .. import models
    arms = json.loads((OUT / (role + ".earlier.json")).read_text(encoding="utf-8"))["arms"]
    order = sorted(arms, key=lambda a: -sum(r["right"] for r in arms[a]["rows"] if r["task"] < SECOND))
    among = range(len(TASKS)) if among is None else among
    replies = [(a, r) for a in order for r in arms[a]["rows"]]
    if more:
        again = json.loads(more[0].read_text(encoding="utf-8"))["arms"]
        replies += [(a, r) for a in order for r in again["%s, %s" % (a, more[1])]["rows"]]
    said = {i: [(a, c) for a, r in replies if r["task"] == i for c in _cells(r["reply"]) if c] for i in among}
    each = sorted({(i, c) for i in said for _, c in said[i]})
    score = dict(zip(each, score_apart([(i, [c]) for i, c in each])))
    world, llm = World(), _load(models.ROLES["jev"]["file"], layers, 4096)
    out = {"model": models.ROLES["jev"]["file"], "arms": {}}

    def put(arm, i, cell, **more):
        got = score.get((i, cell)) or {"right": False, "why": "nothing to pick"}
        out["arms"].setdefault(arm, {"rows": []})["rows"].append({"task": i, "reply": cell, "right": got["right"], "why": got["why"], **more})

    for i in among:
        _, name, comment, _ = TASKS[i]
        have = tries([(a, c, score[i, c]) for a, c in said[i]])
        put("the first that runs", i, have[0]["cell"] if have else "", of=len(have))
        put("what most do", i, max(have, key=lambda h: len(h["by"]))["cell"] if have else "", of=len(have))
        some = {"cells and what they show": {h["cell"]: "shows " + h["sees"] for h in have}, "cells only": dict.fromkeys((c for _, c in said[i]), "")}
        for arm, options, seed in (("JEV, cells only", some["cells only"], 1), ("JEV, cells and what they show", some["cells and what they show"], 1), ("JEV, the same in another order", some["cells and what they show"], 2)):
            options = random.Random(i * 10 + seed).sample(list(options.items()), len(options))
            t0 = time.time()
            got = _ask(llm, notebook(world, name, comment), "Which cell does what the comment asks?", dict(options)) if len(options) > 1 else {"choice": options[0][0] if options else "", "confidence": None}
            put(arm, i, got["choice"], confidence=got["confidence"], of=len(options), blind=sum(score[i, c]["right"] for c, _ in options) / max(1, len(options)), seconds=round(time.time() - t0, 2))
    llm.close()
    return out


def jev(layers, style="soup"):
    from .. import models
    world, llm = World(), _load(models.ROLES["jev"]["file"], layers, 4096)
    out, t0 = {"model": models.ROLES["jev"]["file"], "arms": {"which cell": {"rows": []}, "which control": {"rows": []}}}, time.time()
    for i, (family, name, comment, gold) in enumerate(TASKS):
        gold = answer(i, style)
        options = _others(i, style=style) + [gold]
        options.insert((i * 5) % 6, options.pop())  # the right one is not always last
        got = _ask(llm, notebook(world, name, comment), "Which cell does what the comment asks?", dict.fromkeys(options, ""))
        out["arms"]["which cell"]["rows"].append({"task": i, "right": got["choice"] == gold, "reply": got["choice"], "confidence": got["confidence"], "of": 6})
        if family != "act" or style != "soup":
            continue  # the page's controls are the same in every design
        said = re.search(r'(?:click|fill)\("([^"%]+)"', TASKS[i][3])
        have = controls(world, OPENINGS[name][1])
        want = next((k for fits in (str.__eq__, str.startswith, str.__contains__) for k in have if said and fits(k, _norm(said.group(1)))), None)
        if want is None:
            continue
        near = list(have)
        at = near.index(want)
        near = near[max(0, at - 24):at + 24]  # shortcut: 48 around the right one; JEV has 52 letters, page through more when it drives a browser
        got = _ask(llm, "A web page: %s" % OPENINGS[name][1], "What do you press or type in first, to do this: %s" % comment, dict.fromkeys((have[k] for k in near), ""))
        out["arms"]["which control"]["rows"].append({"task": i, "right": _norm(got["choice"]) == want, "reply": got["choice"], "confidence": got["confidence"], "of": len(near)})
    for arm in out["arms"].values():
        arm["seconds"] = round(time.time() - t0, 1)
    llm.close()
    return out


def report():
    from collections import Counter
    families = list(dict.fromkeys(t[0] for t in TASKS))
    for part, among in (("the first tasks, which shaped it", range(FIRST)), ("the later tasks", range(FIRST, SECOND)), ("the second try's own tasks", range(SECOND, THIRD))):
        count = Counter(TASKS[i][0] for i in among)
        print("\n%-40s%8s" % (part, "all") + "".join("%10s" % ("%s/%d" % (f, count[f])) for f in families))
        for file in sorted(OUT.glob("*.json")):
            got = json.loads(file.read_text(encoding="utf-8"))
            for arm, rows in ((a, [r for r in x["rows"] if r["task"] in among]) for a, x in got["arms"].items()):
                n = Counter(TASKS[r["task"]][0] for r in rows if r["right"])
                if rows:
                    print("%-40s%8s" % ("%s, %s" % (got["model"][:18], arm), "%d/%d" % (sum(n.values()), len(rows))) + "".join("%10d" % n[f] for f in families))
    for file in sorted(OUT.glob("*.json")):
        got = json.loads(file.read_text(encoding="utf-8"))
        why = Counter(re.sub(r"['\"].*?['\"]", "_", r["why"])[:60] for x in got["arms"].values() for r in x["rows"] if r.get("why"))
        if why:
            print("\n%s fails by: %s" % (got["model"][:22], "; ".join("%s %d" % x for x in why.most_common(9))))


def main(argv=None):
    ap = argparse.ArgumentParser()
    for flag in ("freeze", "check", "show", "jev", "pick", "grade", "report", "more"):
        ap.add_argument("--" + flag, action="store_true")  # --grade: the control's own replies, run with the library as it is now
    ap.add_argument("--model", choices=MODELS)
    ap.add_argument("--second", choices=("old", "new"), help="try stopped replies again: on every third task of the old ones, or on this step's own")
    ap.add_argument("--style", choices=EARLIER, help="with --check or --jev: that design's answers")
    ap.add_argument("--earlier", action="store_true", help="with --model: in a note already using each design")
    ap.add_argument("--layers", type=int, default=-1, help="layers on the GPU; all by default")
    ap.add_argument("--luck", nargs=2, metavar=("FILE", "ARM"), help="the right replies of an arm, tried again on thinned pages")
    ap.add_argument("--score", action="store_true", help=argparse.SUPPRESS)
    a = ap.parse_args(argv)
    if a.score:
        _score()
        return 0
    if a.luck:
        lucky(*a.luck)
        return 0
    if a.freeze:
        freeze()
        return 0
    if a.check:
        return 0 if check(a.show, a.style or "soup") else 1
    if a.model:
        file = OUT / (a.model + (".earlier" if a.earlier else "") + ".json")
        old = json.loads(file.read_text(encoding="utf-8")) if a.more else {"arms": {}}
        done = {r["task"] for x in old["arms"].values() for r in x["rows"]}
        got = write(a.model, a.layers, tuple(EARLIER) if a.earlier else ("",), [i for i in range(THIRD) if i not in done])
        for arm, x in old["arms"].items():
            got["arms"][arm] = {"rows": x["rows"] + got["arms"][arm]["rows"], "seconds": x["seconds"] + got["arms"][arm]["seconds"]}
        file.write_text(json.dumps(got, indent=1, ensure_ascii=False), encoding="utf-8")
        grade(file)
    if a.second:
        file = OUT / ("chat.second.%s.json" % a.second)
        file.write_text(json.dumps(second("chat", a.layers, range(1, SECOND, 3) if a.second == "old" else range(SECOND, THIRD)), indent=1, ensure_ascii=False), encoding="utf-8")
        grade(file)
    if a.jev:
        (OUT / ("jev.json" if a.style in (None, "soup") else "jev.%s.json" % a.style)).write_text(json.dumps(jev(a.layers, a.style or "soup"), indent=1, ensure_ascii=False), encoding="utf-8")
    if a.pick:
        file, out = OUT / "chat.second.new.json", {}
        for way in (None, *AFTER):  # this step's own tasks: the first tries alone, then with each kind of second try
            got = pick(a.layers, among=range(SECOND, THIRD), more=way and (file, way))
            out.update({"%s; %s" % (way or "first tries", arm): x for arm, x in got["arms"].items()})
        (OUT / "pick.new.json").write_text(json.dumps(dict(got, arms=out), indent=1, ensure_ascii=False), encoding="utf-8")
    if a.grade:
        for role in MODELS:
            if (OUT / (role + ".json")).exists():
                grade(OUT / (role + ".json"), OUT / (role + ".same.json"))
    report()
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
