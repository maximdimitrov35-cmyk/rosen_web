// 📚 Study Hub — card rendering (Markdown + simple maths) and the guest demo deck.
import DOMPurify from "dompurify";
import { marked } from "marked";
import { makeCard, mathToHtml, readDeck, deckStats, type Card, type CardInput, type Deck } from "./study";
import type { Lang } from "./i18n";

const MATH = /\$\$([\s\S]+?)\$\$|\\\[([\s\S]+?)\\\]|\\\(([\s\S]+?)\\\)|(?<![\\$\w])\$(?!\s)([^$\n]+?)(?<!\s)\$(?!\w)/g;

/** Card text → safe HTML. Maths is pulled out before Markdown (so _ and * inside $…$ survive). */
export function cardHtml(text: string): string {
  const math: string[] = [];
  const src = String(text || "").replace(MATH, (_m, a, b, c, d) => {
    const block = a !== undefined || b !== undefined;
    math.push(`<span class="math${block ? " block" : ""}">${mathToHtml(a ?? b ?? c ?? d ?? "")}</span>`);
    return `@@M${math.length - 1}@@`;
  });
  let html = marked.parse(src, { breaks: true, gfm: true, async: false }) as string;
  html = html.replace(/@@M(\d+)@@/g, (_m, i) => math[Number(i)] || "");
  return DOMPurify.sanitize(html);
}

// ---------------------------------------------------------------- guest demo deck (nothing is saved)
const DEMO: Record<Lang, { name: string; subject: string; cards: CardInput[] }> = {
  en: {
    name: "Demo: quick mix",
    subject: "General",
    cards: [
      { type: "basic", front: "What is the capital of Bulgaria?", back: "Sofia" },
      { type: "reversible", front: "Mitochondria", back: "The powerhouse of the cell (makes ATP)" },
      { type: "cloze", front: "Water boils at {{c1::100}} °C at sea level.", back: "" },
      { type: "mc", front: "Which planet is the largest?", back: "Jupiter", options: ["Jupiter", "Saturn", "Earth", "Mars"] },
      { type: "typed", front: "Chemical symbol for gold?", back: "Au" },
      { type: "basic", front: "What is $\\frac{1}{2} + \\frac{1}{4}$?", back: "$\\frac{3}{4}$" },
      { type: "typed", front: "$x^2 = 49$ and $x > 0$. What is $x$?", back: "7" },
      { type: "basic", front: "Who painted the **Mona Lisa**?", back: "Leonardo da Vinci" },
    ],
  },
  bg: {
    name: "Демо: бърз микс",
    subject: "Общи",
    cards: [
      { type: "basic", front: "Коя е столицата на България?", back: "София" },
      { type: "reversible", front: "Митохондрия", back: "Енергийната централа на клетката (произвежда АТФ)" },
      { type: "cloze", front: "Водата кипи при {{c1::100}} °C на морското равнище.", back: "" },
      { type: "mc", front: "Коя е най-голямата планета?", back: "Юпитер", options: ["Юпитер", "Сатурн", "Земя", "Марс"] },
      { type: "typed", front: "Химичен символ на златото?", back: "Au" },
      { type: "basic", front: "Колко е $\\frac{1}{2} + \\frac{1}{4}$?", back: "$\\frac{3}{4}$" },
      { type: "typed", front: "$x^2 = 49$ и $x > 0$. Колко е $x$?", back: "7" },
      { type: "basic", front: "Кой е нарисувал **Мона Лиза**?", back: "Леонардо да Винчи" },
    ],
  },
  fr: {
    name: "Démo : petit mélange",
    subject: "Culture générale",
    cards: [
      { type: "basic", front: "Quelle est la capitale de la Bulgarie ?", back: "Sofia" },
      { type: "reversible", front: "Mitochondrie", back: "La centrale énergétique de la cellule (produit l'ATP)" },
      { type: "cloze", front: "L'eau bout à {{c1::100}} °C au niveau de la mer.", back: "" },
      { type: "mc", front: "Quelle est la plus grande planète ?", back: "Jupiter", options: ["Jupiter", "Saturne", "Terre", "Mars"] },
      { type: "typed", front: "Symbole chimique de l'or ?", back: "Au" },
      { type: "basic", front: "Combien font $\\frac{1}{2} + \\frac{1}{4}$ ?", back: "$\\frac{3}{4}$" },
      { type: "typed", front: "$x^2 = 49$ et $x > 0$. Combien vaut $x$ ?", back: "7" },
      { type: "basic", front: "Qui a peint la **Joconde** ?", back: "Léonard de Vinci" },
    ],
  },
  ru: {
    name: "Демо: быстрый микс",
    subject: "Общее",
    cards: [
      { type: "basic", front: "Какая столица Болгарии?", back: "София" },
      { type: "reversible", front: "Митохондрия", back: "Энергостанция клетки (производит АТФ)" },
      { type: "cloze", front: "Вода кипит при {{c1::100}} °C на уровне моря.", back: "" },
      { type: "mc", front: "Какая планета самая большая?", back: "Юпитер", options: ["Юпитер", "Сатурн", "Земля", "Марс"] },
      { type: "typed", front: "Химический символ золота?", back: "Au" },
      { type: "basic", front: "Сколько будет $\\frac{1}{2} + \\frac{1}{4}$?", back: "$\\frac{3}{4}$" },
      { type: "typed", front: "$x^2 = 49$ и $x > 0$. Чему равен $x$?", back: "7" },
      { type: "basic", front: "Кто написал **Мону Лизу**?", back: "Леонардо да Винчи" },
    ],
  },
};

export function demoDeck(lang: Lang, now = Date.now()): { deck: Deck; cards: Card[] } {
  const d = DEMO[lang] || DEMO.en;
  const cards = d.cards.map((c, i) => makeCard(c, `demo${i}`, now - 1000 + i));
  const deck = readDeck("demo", { name: d.name, emoji: "🧪", color: "#a78bfa", subject: d.subject, card_count: cards.length, new_per_day: 20, stats: deckStats(cards, now) });
  return { deck, cards };
}
