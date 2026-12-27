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

from .cell_designs import _norm, code_of, unsafe

DRESS = os.environ.get("DOMVEC_CELL_STYLE", "")  # read by the scoring processes too
OUT = Path(__file__).resolve().parents[2] / "build_analytics" / "soup_control"
PAGES, NOTES = OUT / "pages.json.gz", OUT / "vault"
VAULT = Path.home() / "Downloads" / "test"
INDEX = "research/Journals and Publications.md"
W = "https://en.wikipedia.org/wiki/"
DDG = "https://html.duckduckgo.com/html/?q="
IANA = "https://www.iana.org/"
#: The models, by what is on this machine; the user named the three (317). DOMVEC_WRITER puts another file in the writer's place (322).
MODELS = {"chat": os.environ.get("DOMVEC_WRITER") or "Nous-Hermes-2-Mistral-7B-DPO.Q4_0.gguf", "lfm": "LFM3-Omni-2B-Q8_0.gguf"}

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
        self.names.pop("print", None)
        self.names.update(Database=f.Database, browser=f.Browser, Browser=f.Browser, soup=self._soup, Vault=self.vault, vault=self.vault, _page=self._soup, open=self._open)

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
            return self.maps.get(q["url"], missing)
        if path.startswith("/chunk/"):
            u, lines = self.chunk.get(unquote(path[7:]), ("", []))
            return {"url": u, "cid": unquote(path[7:]), "lines": lines, "xpath": lines[0]["key"].split("|")[1] if lines else ""}
        return missing

    def _search(self, query, k=5, where=""):
        want = set(_norm(query).split())
        rank = sorted(self.chunk, key=lambda c: -len(want & set(_norm(" ".join(str(l.get("text")) for l in self.chunk[c][1])).split())))
        return [{"cid": c, "url": self.chunk[c][0], "text": ""} for c in rank[:k]]

    def _lines(self, url):
        m = self.maps.get(url) or {"chunks": {}, "lines": {}}
        return [l for cid in self.f._top_down(m["chunks"]) for l in m["lines"].get(cid) or [] if "|" in str(l.get("key"))]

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
        value, printed = _run(code, ns)
        return {"views": _views(value, printed), "did": [d if d[0] != "save" else ("save", d[1], _norm(d[2])) for d in self.did],
                "at": self.at.get(getattr(self.f.web._now, "name", ""), "")}  # where the browser used last is, whatever the cell calls it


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


def right(family, got, want):
    if family == "save":
        a, b = ([d for d in x["did"] if d[0] == "save"] for x in (got, want))
        words = set(re.findall(r"\w{4,}", b[0][2])) - set(re.findall(r"\w{4,}", want["gold"] + " python"))  # what the page said, not what the answer typed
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
    family, name, _, gold = task
    want = world.run(name, gold)
    return dict(want, comment=task[2], gold=_norm(gold), quiet="h2" not in gold)  # what a press gives back is no answer; what it did is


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
