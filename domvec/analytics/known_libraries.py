"""Which web libraries does the local model already know (PLUGIN_GOAL 320, 9)? For each: does it write the library's own call
unaided after the usual opening lines, how many tokens the usual line for the job takes, and how surprising that line is to it.
A library that does not exist is the planted arm: a probe that calls it known measures nothing.

    python -m domvec.analytics.known_libraries"""
from __future__ import annotations

import re

from . import soup_control as sc

READ, ACT = "# show the text of every h2 heading\n", "# type tides into the search box and press Go\n"
KNOWN = [  # library, its opening lines, job, the usual line, what shows it knows the call
    ("BeautifulSoup", 'from bs4 import BeautifulSoup\nsoup = BeautifulSoup(html, "html.parser")', READ, '[h.text for h in soup.find_all("h2")]', r"soup\.(find_all|select)\("),
    ("lxml", 'from lxml import html\ntree = html.fromstring(page)', READ, 'tree.xpath("//h2/text()")', r"tree\.(xpath|cssselect)\("),
    ("Scrapy", 'import scrapy\n# in a spider\'s parse(self, response):', READ, 'response.css("h2::text").getall()', r"response\.(css|xpath)\("),
    ("parsel", 'from parsel import Selector\nsel = Selector(text=html)', READ, 'sel.css("h2::text").getall()', r"sel\.(css|xpath)\("),
    ("pyquery", 'from pyquery import PyQuery as pq\ndoc = pq(html)', READ, '[h.text() for h in doc("h2").items()]', r"doc\(['\"]"),
    ("requests-html", 'from requests_html import HTMLSession\nr = HTMLSession().get(url)', READ, '[h.text for h in r.html.find("h2")]', r"r\.html\.(find|xpath)\("),
    ("selectolax", 'from selectolax.parser import HTMLParser\ntree = HTMLParser(html)', READ, '[h.text() for h in tree.css("h2")]', r"tree\.css\("),
    ("Selenium", 'from selenium import webdriver\nfrom selenium.webdriver.common.by import By\ndriver = webdriver.Chrome()\ndriver.get(url)', READ, '[h.text for h in driver.find_elements(By.TAG_NAME, "h2")]', r"driver\.find_elements\(By\."),
    ("Playwright", 'from playwright.sync_api import sync_playwright\npage = browser.new_page()\npage.goto(url)', READ, 'page.locator("h2").all_inner_texts()', r"page\.(locator|query_selector_all|get_by_role|eval_on_selector_all|inner_text)\("),
    ("ours, soup", 'page = soup(url)', READ, 'page.find_all("h2")', r"page\.find_all\("),
    ("ours, parts", 'page = web.open(url)', READ, 'page.headings', r"page\.headings"),
    ("Selenium", 'from selenium import webdriver\nfrom selenium.webdriver.common.by import By\ndriver = webdriver.Chrome()\ndriver.get(url)', ACT, 'driver.find_element(By.NAME, "q").send_keys("tides")\ndriver.find_element(By.NAME, "go").click()', r"find_element\(By\.[\s\S]*send_keys\([\s\S]*(click|submit|RETURN|ENTER)"),
    ("Playwright", 'from playwright.sync_api import sync_playwright\npage = browser.new_page()\npage.goto(url)', ACT, 'page.get_by_label("Search").fill("tides")\npage.get_by_role("button", name="Go").click()', r"(page\.(fill|type)\(|\.(fill|type)\()[\s\S]*(click|press)\("),
    ("MechanicalSoup", 'import mechanicalsoup\nbrowser = mechanicalsoup.StatefulBrowser()\nbrowser.open(url)', ACT, 'browser.select_form()\nbrowser["q"] = "tides"\nbrowser.submit_selected()', r"select_form\([\s\S]*submit_selected\("),
    ("Helium", 'from helium import *\nstart_chrome(url)', ACT, 'write("tides", into="Search")\nclick("Go")', r"write\([\s\S]*(click|press)\("),
    ("Splinter", 'from splinter import Browser\nbrowser = Browser()\nbrowser.visit(url)', ACT, 'browser.fill("q", "tides")\nbrowser.find_by_text("Go").click()', r"browser\.fill\([\s\S]*find_by_\w+\("),
    ("ours, soup", 'site = web.browser(url)', ACT, 'site.fill("Search", "tides")\nsite.click("Go")', r"site\.fill\([\s\S]*site\.click\("),
    ("ours, parts", 'page = web.open(url)', ACT, 'page.fields["Search"] = "tides"\npage.buttons["Go"].press()', r"page\.fields\["),
    ("ours, verbs", 'from web import *\ngo(url)', ACT, 'write("tides", into="Search")\nclick("Go")', r"write\([\s\S]*click\("),
    ("Zorbit (made up)", 'import zorbit\npage = zorbit.Leaf(html)', READ, 'page.gribble("h2")', r"page\.gribble\("),  # planted: must come out unknown
]

#: The names our library takes over: a borrowed one stands in the usual line of a library the model knows.
BORROWED = {"find": "requests-html", "find_all": "BeautifulSoup", "css": "Scrapy", "xpath": "lxml", "fill": "Playwright", "click": "Playwright"}


def main():
    from llama_cpp import Llama

    from .. import models
    llm = Llama(model_path=str(models.find(sc.MODELS["chat"])), n_ctx=512, n_gpu_layers=-1, n_threads=4, verbose=False, seed=0, logits_all=True)
    for lib, opening, job, line, call in KNOWN:
        text = opening + "\n\n" + job
        said = llm.create_completion(text, max_tokens=70, temperature=0.0, stop=["\n\n\n", "\n#", "```"])["choices"][0]["text"]
        got = llm.create_completion(text + line, max_tokens=1, temperature=0.0, echo=True, logprobs=1)["choices"][0]["logprobs"]
        mine = [p for p, at in zip(got["token_logprobs"], got["text_offset"]) if p is not None and len(text) <= at < len(text + line)]
        print("%-16s %-4s knows %-3s usual line: %2d tokens, %4.0f bits | writes: %s" % (
            lib, "read" if job == READ else "act", "yes" if re.search(call, said) else "no", len(mine), -sum(mine) / 0.6931,
            " // ".join(l.strip() for l in said.strip().splitlines() if l.strip())[:130]))
    llm.close()


if __name__ == "__main__":
    main()
