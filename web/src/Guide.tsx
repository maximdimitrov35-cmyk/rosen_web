import { useEffect, useRef, useState } from "react";

/**
 * 5.0w first-time guide: a short, skippable walkthrough.
 * Signed in: shown once (remembered on users/{uid}.guide_seen). Guests: once per browser (localStorage).
 * Reopen any time from "❓ Guide" in the sidebar.
 */
export interface GuideStep {
  icon: string;
  title: string;
  body: string;
}

export const GUIDE_VERSION = 1;
export const GUEST_GUIDE_KEY = "rosen_guide_seen_v1";

export const SIGNED_IN_STEPS: GuideStep[] = [
  {
    icon: "👋",
    title: "Welcome to Росен",
    body: "Ask me anything and I'll answer as I type. Your chats are saved in the sidebar, up to 12 at a time.",
  },
  {
    icon: "📎",
    title: "Files, screenshots & pictures",
    body: "Tap the paperclip, paste or drag in screenshots, PDFs or text files and ask about them. Say \"make an image of…\" and I'll draw it.",
  },
  {
    icon: "🔎",
    title: "Search, weather & voice",
    body: "Turn on 🔎 for fresh answers from the web, with sources. Ask about the weather and allow your location. Tap the mic to talk instead of type.",
  },
  {
    icon: "✨",
    title: "Interactive replies",
    body: "Ask for a quiz, checklist, table or chart and you get a real one to tap, tick and sort. Try \"quiz me on…\".",
  },
  {
    icon: "⚡",
    title: "FastAsk",
    body: "The buttons above the message box ask me a saved question in one tap. Tap ✏️ to make, edit, delete and reorder your own.",
  },
  {
    icon: "📅",
    title: "Tasks & Calendar",
    body: "Your own tasks and calendar live in the sidebar, and I can see what's coming up. When I suggest something, tap Add as task or Add to calendar.",
  },
  {
    icon: "💰",
    title: "Finances & Notes",
    body: "Track money and keep notes, locked behind your own Hash Pass. I never see your finances or Private notes, and I only read Normal notes when you allow it.",
  },
];

export const GUEST_STEPS: GuideStep[] = [
  {
    icon: "👋",
    title: "Welcome to Росен",
    body: "Ask me anything and I'll answer as I type. Guest chats aren't saved, and you get 20 messages.",
  },
  {
    icon: "📎",
    title: "Files, screenshots & pictures",
    body: "Tap the paperclip, paste or drag in screenshots, PDFs or text files and ask about them. Say \"make an image of…\" and I'll draw it.",
  },
  {
    icon: "🔎",
    title: "Search & weather",
    body: "Turn on 🔎 for fresh answers from the web, with sources. Ask about the weather and allow your location.",
  },
  {
    icon: "✨",
    title: "Interactive replies",
    body: "Ask for a quiz, checklist, table or chart and you get a real one to tap, tick and sort. Try \"quiz me on…\".",
  },
  {
    icon: "⚡",
    title: "FastAsk",
    body: "The buttons above the message box ask me a question in one tap. Create an account to make your own.",
  },
  {
    icon: "🔓",
    title: "Want more?",
    body: "Create a free account to save your chats and use the mic, Tasks, Calendar and Finances & Notes.",
  },
];

export function guestGuideSeen(): boolean {
  try {
    return localStorage.getItem(GUEST_GUIDE_KEY) === "1";
  } catch {
    return true; // storage blocked: don't nag every visit
  }
}

export function markGuestGuideSeen() {
  try {
    localStorage.setItem(GUEST_GUIDE_KEY, "1");
  } catch {
    /* storage blocked */
  }
}

export default function Guide({ guest, onClose }: { guest: boolean; onClose: () => void }) {
  const steps = guest ? GUEST_STEPS : SIGNED_IN_STEPS;
  const [i, setI] = useState(0);
  const step = steps[i];
  const last = i === steps.length - 1;
  const primaryRef = useRef<HTMLButtonElement>(null);
  const closed = useRef(false);

  const close = () => {
    if (closed.current) return; // double tap on Done / Skip
    closed.current = true;
    onClose();
  };

  useEffect(() => {
    primaryRef.current?.focus();
  }, [i]);

  function onKey(e: React.KeyboardEvent) {
    if (e.key === "Escape") {
      e.preventDefault();
      close();
    } else if (e.key === "ArrowRight" && !last) {
      e.preventDefault();
      setI(i + 1);
    } else if (e.key === "ArrowLeft" && i > 0) {
      e.preventDefault();
      setI(i - 1);
    } else if (e.key === "Tab") {
      // keep focus inside the guide
      const els = Array.from(
        (e.currentTarget as HTMLElement).querySelectorAll<HTMLButtonElement>("button:not(:disabled)"),
      );
      if (!els.length) return;
      const first = els[0];
      const end = els[els.length - 1];
      if (e.shiftKey && document.activeElement === first) {
        e.preventDefault();
        end.focus();
      } else if (!e.shiftKey && document.activeElement === end) {
        e.preventDefault();
        first.focus();
      }
    }
  }

  return (
    <div className="guide-wrap" onKeyDown={onKey}>
      <div className="guide" role="dialog" aria-modal="true" aria-labelledby="guide-title" aria-describedby="guide-body">
        <div className="guide-top">
          <span className="guide-count" aria-live="polite">
            {i + 1} / {steps.length}
          </span>
          {!last && (
            <button className="guide-skip" onClick={close}>
              Skip
            </button>
          )}
        </div>
        <div className="guide-icon" aria-hidden="true">
          {step.icon}
        </div>
        <h2 id="guide-title" className="guide-title">
          {step.title}
        </h2>
        <p id="guide-body" className="guide-body">
          {step.body}
        </p>
        <div className="guide-dots" aria-hidden="true">
          {steps.map((_, n) => (
            <span key={n} className={`guide-dot ${n === i ? "on" : ""}`} />
          ))}
        </div>
        <div className="guide-actions">
          <button className="btn" onClick={() => setI(i - 1)} disabled={i === 0}>
            Back
          </button>
          <button ref={primaryRef} className="btn primary" onClick={() => (last ? close() : setI(i + 1))}>
            {last ? "Done" : "Next"}
          </button>
        </div>
      </div>
    </div>
  );
}
