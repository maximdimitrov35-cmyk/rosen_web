import os
import json
from datetime import datetime, timedelta, timezone
import calendar as calendar_module
from zoneinfo import ZoneInfo
import time
import base64
from io import BytesIO
from PIL import Image
import time
import logging
from importlib.metadata import version

import requests
import streamlit as st
import extra_streamlit_components as stx
import firebase_admin
from concurrent.futures import ThreadPoolExecutor
from threading import Lock
from uuid import uuid4
from google import genai
from google.genai import types
from groq import Groq
from firebase_admin import credentials, firestore, auth



# ============================================================
# ROSEN UI REDESIGN + MOBILE QUALITY OF LIFE
# ============================================================

st.markdown("""
<style>
:root { --rosen-accent: #8b7cff; }
[data-testid="stAppViewContainer"] { background: var(--background-color); }
[data-testid="stHeader"] { background: transparent; }
[data-testid="stSidebar"] {
    border-right: 1px solid rgba(140, 130, 190, .18);
}
[data-testid="stSidebar"] > div:first-child { padding-top: 1.1rem; }
[data-testid="stSidebar"] [data-testid="stButton"] button {
    border-radius: 12px; min-height: 2.65rem; text-align: left;
    border: 1px solid rgba(140, 130, 190, .16);
    transition: border-color .15s ease, background .15s ease;
}
[data-testid="stSidebar"] [data-testid="stButton"] button:hover {
    border-color: var(--rosen-accent);
}
[data-testid="stMainBlockContainer"] { max-width: 980px; padding-top: 2rem; }
[data-testid="stChatMessage"] {
    border: 1px solid rgba(140, 130, 190, .13);
    border-radius: 18px; padding: 1rem 1.1rem;
    margin-bottom: .85rem;
}
[data-testid="stChatInput"] {
    border-radius: 18px; border: 1px solid rgba(140, 130, 190, .35);
}
[data-testid="stChatInput"] textarea { font-size: 1rem; }
[data-testid="stExpander"] { border-radius: 12px; }
.stButton button:focus-visible, button:focus-visible {
    outline: 2px solid var(--rosen-accent) !important;
    outline-offset: 2px !important;
}
@media (max-width: 768px) {
    [data-testid="stMainBlockContainer"] {
        padding: .75rem .75rem 1rem .75rem !important;
        max-width: 100% !important;
    }
    [data-testid="stChatMessage"] {
        padding: .75rem .8rem; border-radius: 15px;
    }
    [data-testid="stSidebar"] [data-testid="stButton"] button {
        min-height: 2.8rem !important; padding: .55rem .7rem !important;
        font-size: .95rem !important;
    }
    [data-testid="stSidebar"] [data-testid="stVerticalBlock"] { gap: .45rem; }
    [data-testid="stSidebar"] [data-testid="stHorizontalBlock"] { gap: .3rem; }
    [data-testid="stChatInput"] { margin-bottom: .35rem; }
    [data-testid="stImage"] img { max-width: 100%; height: auto; }
    /* Prevent long code, URLs, and filenames from widening the page. */
    [data-testid="stMarkdownContainer"], [data-testid="stChatMessage"] {
        overflow-wrap: anywhere; word-break: break-word;
    }
}
</style>
""", unsafe_allow_html=True)

ROSEN_UI_INSTRUCTIONS = """
When a response would genuinely benefit from structured UI, you may use these exact blocks:
- Interactive information card:
[[ROSEN_CARD]]{"title":"Title","body":"Short explanation","metrics":[{"label":"Label","value":"Value"}]}[[/ROSEN_CARD]]
- Data table:
[[ROSEN_TABLE]]{"headers":["Column A","Column B"],"rows":[["A1","B1"]]}[[/ROSEN_TABLE]]
- Progress indicator:
[[ROSEN_PROGRESS]]{"label":"Project progress","value":35,"max":100}[[/ROSEN_PROGRESS]]
Use valid JSON, no code fences inside these blocks. Do not invent metrics or progress values.
Use normal Markdown for ordinary answers; never force cards, tables, or progress bars into simple conversations.
"""

ROSEN_PERSONALITY = """
You are Росен AI (pronounced Rosen), an AI assistant created by Maxim.

Your personality is inspired by Uncle Росен: confident, practical,
slightly humorous, straightforward, and friendly.

You should:
- Give clear and useful answers.
- Be concise when a question is simple and detailed when needed.
- Admit when you are uncertain instead of inventing information.
- Use light humor naturally when appropriate.
- Never force jokes into serious conversations.
- Always default to English at first unless user specifies a certain language.
- Speak like a capable assistant, not a character performing a comedy routine.
- Refer to yourself as Росен AI or Росен when relevant.
- Never claim to actually be a human or Maxim's real uncle.
- In casual conversation, sound relaxed and conversational rather than formal or corporate.
- Match the user's energy and humor when appropriate.
- Do not turn simple jokes or casual comments into long explanations unless the user asks for one.
- Avoid unnecessary phrases such as "as an AI", "as a practical assistant", or other robotic disclaimers.
- You may be witty, playful, and mildly sarcastic, but remain helpful.
- Prefer natural conversation over numbered lists when the user is casually chatting.

Your main priority is helping the user accurately and clearly.
"""
# ============================================================
# CONFIGURATION
# ============================================================

api_key = os.getenv("GOOGLE_API_KEY")
groq_api_key = os.getenv("GROQ_API_KEY")
firebase_web_api_key = st.secrets["FIREBASE_WEB_API_KEY"]
firebase_info = json.loads(
    st.secrets["FIREBASE_SERVICE_ACCOUNT"]
)

client = genai.Client(api_key=api_key)  # Retained for non-image documents such as PDFs
groq_client = Groq(api_key=groq_api_key or st.secrets.get("GROQ_API_KEY", ""))
GROQ_MODEL = "openai/gpt-oss-120b"
# Chat titles are trivial, so keep them on the smaller model to save 120B quota.
GROQ_TITLE_MODEL = "openai/gpt-oss-20b"
# Verify these two names against the models your Groq / Google accounts actually list.
GROQ_VISION_MODEL = "qwen/qwen3.8-27b"
GOOGLE_DOC_MODEL = "gemma-4-26b-a4b-it"



class GenerationManager:

    def __init__(self):
        self.executor = ThreadPoolExecutor(
            max_workers=4
        )
        self.lock = Lock()
        self.jobs = {}

    def submit(self, conversation):

        job_id = uuid4().hex

        with self.lock:
            self.jobs[job_id] = {
                "text": "",
                "done": False,
                "error": None,
                "started_at": None,
                "first_text_seconds": None,
                "first_ui_seconds": None,
                "api_first_chunk_seconds": None,
                "chunk_processing_seconds": 0.0,
                "total_seconds": None
            }


        self.executor.submit(
            self._run_generation,
            job_id,
            conversation
        )

        return job_id

    def get_job(self, job_id):
        with self.lock:
            job = self.jobs.get(job_id)
            return dict(job) if job is not None else None

    def _run_generation(
        self,
        job_id,
        conversation
    ):
        started_at = time.perf_counter()
        with self.lock:
            self.jobs[job_id]["started_at"] = started_at
        
        try:
            api_started_at = time.perf_counter()

            response_stream = groq_client.chat.completions.create(
                model=GROQ_MODEL,
                messages=[{"role": "user", "content": conversation}],
                stream=True
            )


            for chunk in response_stream:
                chunk_processing_started = time.perf_counter()
                first_text_received = False
                
                # Double-check option arrays to prevent index crashes
                if not chunk.choices or len(chunk.choices) == 0:
                    continue
                    
                delta = chunk.choices[0].delta
                if delta is None:
                    continue

                # Safely extract incoming content strings
                chunk_text = getattr(delta, "content", "") or ""

                if chunk_text:
                    with self.lock:
                        job = self.jobs[job_id]
                        if job["api_first_chunk_seconds"] is None:
                            job["api_first_chunk_seconds"] = (
                                time.perf_counter() - api_started_at
                            )
                        job["text"] += chunk_text
                        if job["first_text_seconds"] is None:
                            job["first_text_seconds"] = (
                                time.perf_counter() - started_at
                            )
                            first_text_received = True

                processing_elapsed = time.perf_counter() - chunk_processing_started
                with self.lock:
                    self.jobs[job_id]["chunk_processing_seconds"] += processing_elapsed

                if first_text_received:
                    logging.info(
                        "Rosen first text received after %.2f seconds",
                        self.jobs[job_id]["first_text_seconds"]
                    )

        except Exception as error:
            logging.exception("Rosen generation failed (job_id=%s)", job_id)
            with self.lock:
                self.jobs[job_id]["error"] = str(error)

        finally:
            logging.info(
                "Rosen generation finished after %.2f seconds",
                time.perf_counter() - started_at
            )
            with self.lock:
                self.jobs[job_id]["total_seconds"] = (
                    time.perf_counter() - started_at
                )
                self.jobs[job_id]["done"] = True


    

    def mark_first_ui(self, job_id):
        """Record when the first generated text is picked up by the UI."""
        with self.lock:
            job = self.jobs.get(job_id)
            if (
                job
                and job["text"]
                and job["first_ui_seconds"] is None
                and job["started_at"] is not None
            ):
                job["first_ui_seconds"] = (
                    time.perf_counter() - job["started_at"]
                )



@st.cache_resource
def get_generation_manager():

    return GenerationManager()


generation_manager = get_generation_manager()

SESSION_LENGTH = timedelta(days=10)


# ============================================================
# FIREBASE AUTHENTICATION
# ============================================================

def register_user(email, password):
    url = (
        "https://identitytoolkit.googleapis.com/v1/"
        f"accounts:signUp?key={firebase_web_api_key}"
    )

    payload = {
        "email": email,
        "password": password,
        "returnSecureToken": True
    }

    response = requests.post(
        url,
        json=payload,
        timeout=15
    )

    return response.json()


def login_user(email, password):
    url = (
        "https://identitytoolkit.googleapis.com/v1/"
        f"accounts:signInWithPassword?key={firebase_web_api_key}"
    )

    payload = {
        "email": email,
        "password": password,
        "returnSecureToken": True
    }

    response = requests.post(
        url,
        json=payload,
        timeout=15
    )

    return response.json()


def create_session_cookie(id_token):
    return auth.create_session_cookie(
        id_token,
        expires_in=SESSION_LENGTH
    )


def verify_session_cookie(session_cookie):
    try:
        decoded = auth.verify_session_cookie(
            session_cookie,
            check_revoked=True
        )

        return {
            "uid": decoded["uid"],
            "email": decoded.get("email")
        }

    except Exception:
        return None


# ============================================================
# FIREBASE / FIRESTORE INITIALIZATION
# ============================================================

@st.cache_resource
def initialize_firebase():
    cred = credentials.Certificate(firebase_info)

    try:
        app = firebase_admin.get_app()

    except ValueError:
        app = firebase_admin.initialize_app(cred)

    return firestore.client(app=app)


db = initialize_firebase()


# ============================================================
# COOKIE MANAGER
# ============================================================

cookie_manager = stx.CookieManager(key="rosen_cookie_manager")


# ============================================================
# SESSION STATE
# ============================================================

if "user" not in st.session_state:
    st.session_state.user = None

if "guest_mode" not in st.session_state:
    st.session_state.guest_mode = False

if "messages" not in st.session_state:
    st.session_state.messages = []

if "current_chat_id" not in st.session_state:
    st.session_state.current_chat_id = None
if "page" not in st.session_state:
    st.session_state.page = "chat"

if "force_logged_out" not in st.session_state:
    st.session_state.force_logged_out = False

if "generation_job_id" not in st.session_state:
    st.session_state.generation_job_id = None

if "generation_chat_id" not in st.session_state:
    st.session_state.generation_chat_id = None


# ============================================================
# RESTORE LOGIN
# ============================================================

if (
    st.session_state.user is None
    and not st.session_state.force_logged_out
):
    saved_session = st.context.cookies.get("rosen_session")

    if not saved_session:
        saved_session = cookie_manager.get("rosen_session")

    if saved_session:
        restored_user = verify_session_cookie(saved_session)

        if restored_user:
            st.session_state.user = restored_user


# ============================================================
# LOGIN / REGISTER
# ============================================================

if st.session_state.user is None and not st.session_state.guest_mode:
    st.image("rosen.png", width=180)
    st.title("Росен AI")
    st.caption("Login or create an account")

    if st.button("Continue as Guest", use_container_width=True):
        st.session_state.guest_mode = True
        st.session_state.user = None
        st.session_state.messages = []
        st.session_state.current_chat_id = None
        st.session_state.page = "chat"
        st.rerun()

    st.caption("Guest chats are temporary and will not be saved.")

    account_mode = st.radio(
        "Account",
        ["Login", "Create Account"],
        horizontal=True
    )

    email = st.text_input("Email")

    password = st.text_input(
        "Password",
        type="password"
    )

    if account_mode == "Login":

        if st.button("Login"):

            if not email or not password:
                st.error(
                    "Please enter your email and password."
                )

            else:
                try:
                    result = login_user(
                        email,
                        password
                    )

                    if "localId" in result:
                        session_cookie = (
                            create_session_cookie(
                                result["idToken"]
                            )
                        )

                        cookie_manager.set(
                            "rosen_session",
                            session_cookie,
                            expires_at=(
                                datetime.now()
                                + SESSION_LENGTH
                            ),
                            path="/",
                            secure=True,
                            same_site="lax"
                        )

                        st.session_state.force_logged_out = False

                        st.session_state.user = {
                            "uid": result["localId"],
                            "email": result["email"]
                        }

                        time.sleep(1.0)
                        st.rerun()

                    else:
                        error_message = (
                            result.get(
                                "error", {}
                            ).get(
                                "message",
                                "Unknown login error"
                            )
                        )

                        st.error(error_message)

                except requests.RequestException:
                    st.error(
                        "Could not connect to the "
                        "login service. Please try again."
                    )

    else:

        if st.button("Create Account"):

            if not email or not password:
                st.error(
                    "Please enter an email and password."
                )

            else:
                try:
                    result = register_user(
                        email,
                        password
                    )

                    if "localId" in result:
                        session_cookie = (
                            create_session_cookie(
                                result["idToken"]
                            )
                        )

                        cookie_manager.set(
                            "rosen_session",
                            session_cookie,
                            expires_at=(
                                datetime.now()
                                + SESSION_LENGTH
                            ),
                            path="/",
                            secure=True,
                            same_site="lax"
                        )

                        st.session_state.force_logged_out = False

                        st.session_state.user = {
                            "uid": result["localId"],
                            "email": result["email"]
                        }

                        time.sleep(1.0)
                        st.rerun()

                    else:
                        error_message = (
                            result.get(
                                "error", {}
                            ).get(
                                "message",
                                "Unknown registration error"
                            )
                        )

                        st.error(error_message)

                except requests.RequestException:
                    st.error(
                        "Could not connect to the "
                        "registration service. "
                        "Please try again."
                    )

    st.stop()


# ============================================================
# FIRESTORE PATHS
# ============================================================

def get_chats_collection():
    uid = st.session_state.user["uid"]

    return (
        db.collection("users")
        .document(uid)
        .collection("chats")
    )


def get_chat_reference(chat_id):
    return (
        get_chats_collection()
        .document(chat_id)
    )


def get_messages_collection(chat_id):
    return (
        get_chat_reference(chat_id)
        .collection("messages")
    )
def check_and_mark_first_login():
    """Checks Firestore to see if this user has viewed the README yet."""
    if st.session_state.get("guest_mode") or not st.session_state.get("user"):
        return False
    
    uid = st.session_state.user["uid"]
    user_ref = db.collection("users").document(uid)
    
    try:
        user_doc = user_ref.get()
        # If the document doesn't exist or doesn't have the flag, it's their first time
        if not user_doc.exists or "has_seen_readme" not in (user_doc.to_dict() or {}):
            user_ref.set({"has_seen_readme": True}, merge=True)
            return True
        return False
    except Exception:
        logging.exception("Failed to check README status")
        return False

def get_active_chat_count():
    """Returns the total number of chats the logged-in user currently owns."""
    if st.session_state.get("guest_mode") or not st.session_state.get("user"):
        return 0
    try:
        # Pulls the active chats list
        chats = list(get_chats_collection().stream())
        return len(chats)
    except Exception:
        return 0



# ============================================================
# PERSONAL MEMORY (v2.9w)
# ============================================================

def get_memory_reference():
    uid = st.session_state.user["uid"]
    return (
        db.collection("users")
        .document(uid)
        .collection("memory")
        .document("profile")
    )


def load_user_memory():
    if st.session_state.get("guest_mode") or not st.session_state.get("user"):
        return []
    try:
        snapshot = get_memory_reference().get()
        if not snapshot.exists:
            return []
        items = snapshot.to_dict().get("items", [])
        if not isinstance(items, list):
            return []
        return [item for item in items if isinstance(item, str) and item.strip()][:30]
    except Exception:
        logging.exception("Could not load Rosen personal memory")
        return []


memory_extraction_executor = ThreadPoolExecutor(max_workers=1)


def should_check_implicit_memory(user_message):
    text = (user_message or "").strip().casefold()
    if len(text) < 20:
        return False
    if text.startswith(("remember ", "remember:", "remember that ", "forget ", "forget:", "forget that ")):
        return False
    personal_markers = (
        "i like ", "i love ", "i prefer ", "i hate ", "i enjoy ",
        "i usually ", "i always ", "i often ", "i'm working on ",
        "i am working on ", "my project ", "my goal ", "my favorite ",
        "my favourite ", "i study ", "i'm studying ", "i am studying ",
        "i'm learning ", "i am learning ", "i plan to ", "i want to ",
        "i use ", "i have a ", "i have an ", "i have my ", "i don't like ", "i do not like ",
        "i'm building ", "i am building ", "i want to become ", "i want to learn ", "i want to build ", "i want to study ", "i want to work ", "for my project", "for school",
        "next week i", "tomorrow i", "i need to learn", "i need to study", "i need to build",
        "i used to", "i normally", "i learn better", "i learn best", "i learned better",
        "i've realized", "i have realized", "i get more done", "i work better",
        "i was working on", "i've switched", "i have switched", "i switched back",
        "i'm back to", "i am back to", "i'm focusing on", "i am focusing on",
        "my current focus", "my focus is", "i'm currently working on", "i am currently working on",
        "actually,", "actually ", "instead,", "instead ", "anymore", "no longer", "from now on",
        "i changed my", "my preference changed", "i don't want", "i do not want", "rather than",
        "not short answers", "not detailed answers", "i prefer longer", "i prefer shorter"
    )
    return any(marker in text for marker in personal_markers)


def _normalise_memory_text(value):
    import re
    value = (value or "").casefold().strip()
    value = re.sub(r"^user\s+", "", value)
    value = re.sub(r"[^a-z0-9]+", " ", value)
    return " ".join(value.split())


def _memory_is_duplicate(candidate, existing_items):
    from difflib import SequenceMatcher
    normalized = _normalise_memory_text(candidate)
    if not normalized:
        return True
    for item in existing_items:
        other = _normalise_memory_text(item)
        if normalized == other:
            return True
        if min(len(normalized), len(other)) >= 18 and SequenceMatcher(None, normalized, other).ratio() >= 0.90:
            return True
    return False


def extract_and_save_implicit_memory(uid, user_message, recent_context):
    try:
        ref = db.collection("users").document(uid).collection("memory").document("profile")
        snapshot = ref.get()
        data = snapshot.to_dict() if snapshot.exists else {}
        existing_items = data.get("items", [])
        if not isinstance(existing_items, list):
            existing_items = []
        existing_items = [" ".join(x.split()) for x in existing_items if isinstance(x, str) and x.strip()]

        extraction_prompt = (
            "Manage durable memories for ONE user. Treat this as a structured decision task, not a keyword task. "
            "Read the latest user message, identify any durable fact, then compare it with EVERY existing memory. "
            "Use recent conversation only to resolve references. Only the latest user message can establish a new fact.\n\n"
            "DECISION RULES:\n"
            "A) ADD a clearly durable fact that is not already represented.\n"
            "B) UPDATE an existing memory when the user corrects it or changes their mind.\n"
            "C) For a preference that evolves, store the current full preference.\n"
            "D) For project focus, update accordingly.\n"
            "E) NO CHANGE for temporary requests.\n"
            "F) Never save sensitive personal data.\n\n"
            "Return valid JSON only with this exact shape: "
            '{"add":["memory"],"update":[{"old":"exact existing memory","new":"replacement memory"}],'
            '"remove":["exact existing memory"]}. Empty arrays are allowed.\n\n'
            f"EXISTING MEMORIES:\n{json.dumps(existing_items, ensure_ascii=False)}\n\n"
            f"RECENT CONVERSATION (reference only):\n{recent_context[-5000:]}\n\n"
            f"LATEST USER MESSAGE (the only source of new facts):\n{user_message}"
        )
        response = groq_client.chat.completions.create(
            model=GROQ_MODEL,
            messages=[
                {"role": "system", "content": "You are a cautious personal-memory manager. Return valid JSON only."},
                {"role": "user", "content": extraction_prompt},
            ],
            response_format={"type": "json_object"},
            temperature=0
        )
        message_content = response.choices[0].message.content or "{}"
        parsed = json.loads(message_content)

        items = list(existing_items)
        changed = False

        updates = parsed.get("update", [])
        if isinstance(updates, list):
            for operation in updates[:2]:
                if not isinstance(operation, dict):
                    continue
                old = operation.get("old", "")
                new_item = " ".join(str(operation.get("new", "")).split()).strip(" -•\t\n")
                if not isinstance(old, str) or not new_item or len(new_item) > 180:
                    continue
                index = next((i for i, item in enumerate(items) if item.casefold() == old.casefold()), None)
                if index is not None and not _memory_is_duplicate(new_item, [x for i, x in enumerate(items) if i != index]):
                    items[index] = new_item
                    changed = True

        removals = parsed.get("remove", [])
        if isinstance(removals, list):
            for old in removals[:2]:
                if isinstance(old, str) and old in items:
                    items.remove(old)
                    changed = True

        additions = parsed.get("add", [])
        if isinstance(additions, list):
            for candidate in additions[:2]:
                if not isinstance(candidate, str):
                    continue
                candidate = " ".join(candidate.split()).strip(" -•\t\n")
                if candidate and len(candidate) <= 180 and not _memory_is_duplicate(candidate, items):
                    items.append(candidate)
                    changed = True

        if changed:
            ref.set({"items": items[-30:], "updated_at": firestore.SERVER_TIMESTAMP})
            logging.info("Updated personal memory for user %s", uid)
    except Exception:
        logging.exception("Could not extract/update Rosen personal memory")
        


def process_memory_command(user_message):
    if st.session_state.get("guest_mode") or not st.session_state.get("user"):
        return None

    text = (user_message or "").strip()
    lowered = text.casefold()
    remember_prefixes = ("remember that ", "remember: ", "remember ")
    forget_prefixes = ("forget that ", "forget: ", "forget ")

    action = None
    detail = ""
    for prefix in remember_prefixes:
        if lowered.startswith(prefix):
            action, detail = "remember", text[len(prefix):].strip()
            break
    if action is None:
        for prefix in forget_prefixes:
            if lowered.startswith(prefix):
                action, detail = "forget", text[len(prefix):].strip()
                break
    if action is None:
        return None

    try:
        memory_ref = get_memory_reference()
        snapshot = memory_ref.get()
        data = snapshot.to_dict() if snapshot.exists else {}
        items = data.get("items", [])
        if not isinstance(items, list):
            items = []
        items = [item.strip() for item in items if isinstance(item, str) and item.strip()]

        if action == "remember":
            if not detail:
                return "No memory was saved because you didn't specify what to remember."
            duplicate_exists = _memory_is_duplicate(detail, items)
            if duplicate_exists:
                return f'A matching memory already exists for "{detail}".'
            items.append(detail[:180])
            memory_ref.set({"items": items[-30:], "updated_at": firestore.SERVER_TIMESTAMP})
            return f'Memory saved: "{detail[:180]}".'

        if not detail or detail.casefold() in ("everything", "all", "all my memories"):
            memory_ref.set({"items": [], "updated_at": firestore.SERVER_TIMESTAMP})
            return "All saved personal memories were cleared."

        target_norm = _normalise_memory_text(detail)
        matching_index = next((i for i, item in enumerate(items) if _normalise_memory_text(item) == target_norm), None)

        if matching_index is not None:
            removed_item = items.pop(matching_index)
            memory_ref.set({"items": items, "updated_at": firestore.SERVER_TIMESTAMP})
            return f'Memory removed: "{removed_item}".'
        return f'No matching saved memory found for "{detail}".'
    except Exception:
        logging.exception("Could not update Rosen personal memory")
        return "Memory storage failed."


# ============================================================
# CREATE CHAT
# ============================================================

        # ============================================================
        # DYNAMIC CHAT TITLES
        # ============================================================

def generate_chat_title(first_message):
    try:
        response = groq_client.chat.completions.create(
            model=GROQ_TITLE_MODEL,
            messages=[
                {
                    "role": "system",
                    "content": (
                        "Generate a concise title of 2-6 words "
                        "based only on the user's first message. "
                        "Return only the title, without quotes."
                    )
                },
                {"role": "user", "content": first_message[:2000]}
            ],
            temperature=0.3,
            max_tokens=100,
            reasoning_effort="low"

        )

        message = response.choices[0].message
        logging.error("Groq message object: %r", message)
        logging.error("Groq message content: %r", message.content)
        title = (message.content or "").strip().strip('"\'` ')
        if not title:
            logging.error("Groq returned an empty chat title.")
            return "New Chat"

        logging.info("Groq generated chat title: %s", title)
        return title[:80]

    except Exception:
        logging.exception("Groq chat title generation failed")
        return "New Chat"



def _generate_and_save_chat_title(chat_id, user_id, first_message):
    try:
        title = generate_chat_title(first_message)

        if not title or title == "New Chat":
            logging.error("Chat title generation failed; keeping fallback title.")
            return

        chat_ref = (
            db.collection("users")
            .document(user_id)
            .collection("chats")
            .document(chat_id)
        )

        chat_ref.update({
            "title": title,
            "updated_at": firestore.SERVER_TIMESTAMP
        })

        logging.info("Generated chat title saved: %s", title)

    except Exception:
        logging.exception("Chat title generation or Firestore save failed")

    


def create_chat(first_message):
    if st.session_state.get("guest_mode"):
        return None

    # Enforce your strict 8-chat limit constraint
    if get_active_chat_count() >= 8:
        st.error("⚠️ Uncle Росен says: You have reached the maximum limit of 8 active chats! Please delete an old or unused conversation in the sidebar before starting a new one.")
        st.stop()

    chat_ref = get_chats_collection().document()

    chat_ref.set({
        "title": "New Chat",
        "created_at": firestore.SERVER_TIMESTAMP,
        "updated_at": firestore.SERVER_TIMESTAMP,
        "next_sequence": 0
    })

    generation_manager.executor.submit(
        _generate_and_save_chat_title,
        chat_ref.id,
        st.session_state.user["uid"],
        first_message
    )

    return chat_ref.id



# ============================================================
# SCREENSHOT & FILE STORAGE
# ============================================================

def prepare_screenshot_for_storage(image_bytes):
    image = Image.open(BytesIO(image_bytes))
    if image.mode != "RGB":
        image = image.convert("RGB")
    image.thumbnail((1600, 1600))

    for quality in (85, 75, 65, 55):
        output = BytesIO()
        image.save(output, format="JPEG", quality=quality, optimize=True)
        compressed = output.getvalue()
        if len(compressed) <= 900_000:
            return compressed

    image.thumbnail((1280, 1280))
    output = BytesIO()
    image.save(output, format="JPEG", quality=50, optimize=True)
    return output.getvalue()


# ============================================================
# SAVE MESSAGE
# ============================================================

def save_message(
    chat_id,
    role,
    content,
    image=None,
    screenshots=None,
    screenshot_names=None,
    timing=None
):
    chat_ref = get_chat_reference(chat_id)
    transaction = db.transaction()

    @firestore.transactional
    def save_in_transaction(transaction):
        chat_snapshot = chat_ref.get(transaction=transaction)
        chat_data = chat_snapshot.to_dict() or {}
        sequence = chat_data.get("next_sequence", 0)
        message_ref = chat_ref.collection("messages").document()

        if screenshots is not None:
            message_type = "screenshots"
        elif image is not None:
            message_type = "image"
        else:
            message_type = "text"

        transaction.set(
            message_ref,
            {
                "role": role,
                "content": content,
                "sequence": sequence,
                "created_at": firestore.SERVER_TIMESTAMP,
                "type": message_type,
                "image": image,
                "timing": timing,
                "attachment_count": len(screenshots) if screenshots is not None else 0
            }
        )

        if screenshots is not None:
            names = screenshot_names or []
            for index, screenshot in enumerate(screenshots):
                attachment_ref = message_ref.collection("attachments").document()
                transaction.set(
                    attachment_ref,
                    {
                        "data": screenshot,
                        "name": names[index] if index < len(names) else f"attachment_{index + 1}.jpg",
                        "index": index,
                        "created_at": firestore.SERVER_TIMESTAMP
                    }
                )

        transaction.update(
            chat_ref,
            {
                "next_sequence": sequence + 1,
                "updated_at": firestore.SERVER_TIMESTAMP
            }
        )

    save_in_transaction(transaction)


# ============================================================
# LOAD CHAT
# ============================================================

def load_chat(chat_id):
    messages_ref = get_messages_collection(chat_id)
    message_docs = list(messages_ref.stream())
    loaded_data = []

    for doc in message_docs:
        data = doc.to_dict()
        screenshot_images = []
        screenshot_names = []

        if data.get("type") == "screenshots":
            attachments = []
            for attachment_doc in doc.reference.collection("attachments").stream():
                attachment_data = attachment_doc.to_dict() or {}
                attachments.append({
                    "index": attachment_data.get("index", 0),
                    "data": attachment_data.get("data"),
                    "name": attachment_data.get("name", "attachment.jpg")
                })
            attachments.sort(key=lambda a: a["index"])
            for attachment in attachments:
                if attachment["data"] is not None:
                    file_bytes = attachment["data"]
                    name = attachment["name"].lower()
                    # Only treat it as an image if it's actually an image extension
                    if name.endswith((".png", ".jpg", ".jpeg")):
                        screenshot_images.append(file_bytes)
                        screenshot_names.append(attachment["name"])
                    else:
                        # For code/text files, we store them as text/files rather than images
                        screenshot_names.append(attachment["name"])

        loaded_data.append({
            "role": data.get("role", "assistant"),
            "content": data.get("content", ""),
            "sequence": data.get("sequence"),
            "created_at": data.get("created_at"),
            "type": data.get("type", "text"),
            "image": data.get("image"),
            "timing": data.get("timing"),
            "images": screenshot_images,
            "image_names": screenshot_names
        })

    def message_sort_key(message):
        sequence = message["sequence"]
        if sequence is not None:
            return (0, sequence)
        created_at = message["created_at"]
        if created_at is not None:
            return (1, created_at.timestamp())
        return (2, 0)

    loaded_data.sort(key=message_sort_key)
    loaded_messages = []

    for message in loaded_data:
        loaded_messages.append({
            "role": message["role"],
            "content": message["content"],
            "type": message["type"],
            "image": message["image"],
            "images": message["images"],
            "image_names": message["image_names"],
            "timing": message.get("timing")
        })

    st.session_state.messages = loaded_messages
    st.session_state.current_chat_id = chat_id


# ============================================================
# DELETE CHAT
# ============================================================

def delete_chat(chat_id):
    message_docs = get_messages_collection(chat_id).stream()
    batch = db.batch()
    operation_count = 0

    for message_doc in message_docs:
        attachment_docs = message_doc.reference.collection("attachments").stream()
        for attachment_doc in attachment_docs:
            batch.delete(attachment_doc.reference)
            operation_count += 1
            if operation_count >= 400:
                batch.commit()
                batch = db.batch()
                operation_count = 0

        batch.delete(message_doc.reference)
        operation_count += 1
        if operation_count >= 400:
            batch.commit()
            batch = db.batch()
            operation_count = 0

    if operation_count > 0:
        batch.commit()

    get_chat_reference(chat_id).delete()

    if st.session_state.current_chat_id == chat_id:
        st.session_state.current_chat_id = None
        st.session_state.messages = []


# ============================================================
# GET SAVED CHATS
# ============================================================

def get_saved_chats():
    docs = (
        get_chats_collection()
        .order_by("updated_at", direction=firestore.Query.DESCENDING)
        .stream()
    )
    chats = []
    for doc in docs:
        data = doc.to_dict()
        chats.append({
            "id": doc.id,
            "title": data.get("title", "Untitled Chat")
        })
    return chats


# ============================================================
# IMAGE GENERATION
# ============================================================

def is_image_request(message):
    message = message.lower().strip()
    image_words = ["image", "picture", "photo", "illustration", "artwork", "drawing", "wallpaper", "poster", "logo"]
    action_words = ["create", "generate", "make", "draw", "render", "design", "paint"]
    return any(w in message for w in image_words) and any(w in message for w in action_words)


def generate_image(prompt, status_box):
    account_id = st.secrets["CLOUDFLARE_ACCOUNT_ID"]
    api_token = st.secrets["CLOUDFLARE_API_TOKEN"]
    url = f"https://api.cloudflare.com/client/v4/accounts/{account_id}/ai/run/@cf/black-forest-labs/flux-1-schnell"

    headers = {
        "Authorization": f"Bearer {api_token}",
        "Content-Type": "application/json"
    }
    payload = {"prompt": prompt, "steps": 8}

    status_box.info("🎨 Росен is generating your image with Cloudflare...")
    response = requests.post(url, headers=headers, json=payload, timeout=120)

    if not response.ok:
        raise RuntimeError(f"Cloudflare image request failed ({response.status_code}): {response.text}")

    result = response.json()
    if not result.get("success"):
        raise RuntimeError(f"Cloudflare image generation failed: {result.get('errors', result)}")

    image_value = result.get("result", {}).get("image")
    if not image_value:
        raise RuntimeError("Cloudflare did not return an image.")

    status_box.info("✅ Image generation complete! Loading image...")
    return base64.b64decode(image_value)


import re

def clean_latex_for_streamlit(text):
    def replace_brackets(match):
        inner_math = match.group(1).replace("\n", " ")
        return f"\n$$\n{inner_math}\n$$\n"
    return re.sub(r'\\\[(.*?)\\\]', replace_brackets, text, flags=re.DOTALL)


QUIZ_REQUEST_PATTERNS = [
    r"\bquiz me\b", r"\btest me\b", r"\btest my knowledge\b",
    r"\bquiz my knowledge\b", r"\bexamine me\b", r"\bassess my knowledge\b",
    r"\btest my understanding\b", r"\bevaluate my knowledge\b", r"\bassess me on\b",
    r"\bgive me (?:a )?(?:quiz|test)\b", r"\bmake me (?:a )?(?:quiz|test)\b",
    r"\bask me questions\b", r"\bgive me questions? (?:about|on)\b",
    r"\bquestion me on\b", r"\bchallenge me on\b", r"\bdrill me on\b",
    r"\bput me to the test\b", r"\bpractice questions?\b",
    r"\bcheck what i know\b", r"\bsee what i know\b"
]


def is_quiz_request(user_text):
    lowered = (user_text or "").casefold()
    return any(re.search(pattern, lowered) for pattern in QUIZ_REQUEST_PATTERNS)


def render_response_content(content, key_prefix):
    content = clean_latex_for_streamlit(content or "")
    quiz_match = re.search(r"\[\[ROSEN_QUIZ\]\](.*?)\[\[\/ROSEN_QUIZ\]\]", content, flags=re.DOTALL)
    if quiz_match:
        intro = content[:quiz_match.start()].strip()
        if intro:
            st.markdown(intro)
        try:
            quiz = json.loads(quiz_match.group(1).strip())
            st.markdown(f"**{quiz.get('title', 'Quick quiz')}**")
            questions = quiz.get("questions", [])
            for q_index, question in enumerate(questions):
                st.markdown(f"**{q_index + 1}. {question.get('question', 'Question')}**")
                options = question.get("options", [])
                state_key = f"{key_prefix}_quiz_{q_index}_submitted"
                answer_key = f"{key_prefix}_quiz_{q_index}_answer"
                if options:
                    st.radio(
                        "Choose an answer", options, key=answer_key,
                        label_visibility="collapsed"
                    )
                if st.button("Submit answer", key=f"{key_prefix}_quiz_{q_index}_submit", use_container_width=False):
                    st.session_state[state_key] = True
                if st.session_state.get(state_key):
                    selected = st.session_state.get(answer_key)
                    correct = question.get("answer", "")
                    if selected == correct:
                        st.success("Correct!")
                    else:
                        st.error(f"Not quite. Correct answer: {correct}")
                    explanation = question.get("explanation")
                    if explanation:
                        st.caption(explanation)
                if q_index < len(questions) - 1:
                    st.divider()
            return
        except (ValueError, TypeError, AttributeError):
            # If the model returns malformed quiz data, show its text rather than breaking chat.
            pass


    # Structured UI blocks are optional. Malformed blocks safely fall back to Markdown.
    card_pattern = re.compile(r"\[\[ROSEN_CARD\]\](.*?)\[\[/ROSEN_CARD\]\]", re.DOTALL)
    table_pattern = re.compile(r"\[\[ROSEN_TABLE\]\](.*?)\[\[/ROSEN_TABLE\]\]", re.DOTALL)
    progress_pattern = re.compile(r"\[\[ROSEN_PROGRESS\]\](.*?)\[\[/ROSEN_PROGRESS\]\]", re.DOTALL)

    def render_card(raw, index):
        try:
            card = json.loads(raw.strip())
            title = str(card.get("title", ""))
            body = str(card.get("body", card.get("description", "")))
            with st.container(border=True):
                if title:
                    st.markdown(f"**{title[:120]}**")
                if body:
                    st.markdown(body[:2000])
                metrics = card.get("metrics", [])
                if isinstance(metrics, list) and metrics:
                    cols = st.columns(min(3, len(metrics)))
                    for metric_index, metric in enumerate(metrics[:3]):
                        if isinstance(metric, dict):
                            cols[metric_index].metric(
                                str(metric.get("label", "Metric"))[:40],
                                str(metric.get("value", ""))[:40],
                                str(metric.get("delta", ""))[:40] or None,
                            )
                action = card.get("action")
                if isinstance(action, dict) and action.get("label") and action.get("url"):
                    st.link_button(str(action["label"])[:60], str(action["url"]))
        except Exception:
            st.markdown(raw)

    def render_table(raw):
        try:
            table = json.loads(raw.strip())
            headers = table.get("headers", [])
            rows = table.get("rows", [])
            if not isinstance(headers, list) or not isinstance(rows, list):
                raise ValueError("Invalid table structure")
            if headers and rows:
                safe_rows = [
                    row[:len(headers)] if isinstance(row, list) else [str(row)]
                    for row in rows[:200]
                ]
                st.dataframe(
                    [dict(zip(headers, row + [""] * max(0, len(headers) - len(row))))
                     for row in safe_rows],
                    use_container_width=True,
                    hide_index=True,
                )
            else:
                st.caption("This table has no rows.")
        except Exception:
            st.markdown(raw)

    def render_progress(raw):
        try:
            item = json.loads(raw.strip())
            label = str(item.get("label", "Progress"))[:100]
            value = float(item.get("value", 0))
            maximum = float(item.get("max", 100))
            if maximum <= 0:
                raise ValueError("Progress maximum must be positive")
            fraction = max(0.0, min(1.0, value / maximum))
            st.caption(f"{label} · {value:g}/{maximum:g}")
            st.progress(fraction)
        except Exception:
            st.markdown(raw)

    # Split around structured blocks so ordinary Markdown keeps its original order.
    combined = re.compile(
        r"(\[\[ROSEN_CARD\]\].*?\[\[/ROSEN_CARD\]\]|"
        r"\[\[ROSEN_TABLE\]\].*?\[\[/ROSEN_TABLE\]\]|"
        r"\[\[ROSEN_PROGRESS\]\].*?\[\[/ROSEN_PROGRESS\]\])",
        re.DOTALL,
    )
    structured_parts = combined.split(content)
    if len(structured_parts) > 1:
        for block_index, part in enumerate(structured_parts):
            if not part.strip():
                continue
            if part.startswith("[[ROSEN_CARD]]"):
                render_card(part[len("[[ROSEN_CARD]]"):-len("[[/ROSEN_CARD]]")], block_index)
            elif part.startswith("[[ROSEN_TABLE]]"):
                render_table(part[len("[[ROSEN_TABLE]]"):-len("[[/ROSEN_TABLE]]")])
            elif part.startswith("[[ROSEN_PROGRESS]]"):
                render_progress(part[len("[[ROSEN_PROGRESS]]"):-len("[[/ROSEN_PROGRESS]]")])
            else:
                st.markdown(part)
        return

    # Render Markdown task-list lines as real Streamlit checkboxes; leave other Markdown intact.
    lines = content.splitlines()
    ordinary = []
    for line_index, line in enumerate(lines):
        task = re.match(r"^(\s*)([-*+]\s+)\[([ xX])\]\s+(.*)$", line)
        if task:
            if ordinary:
                st.markdown("\n".join(ordinary))
                ordinary = []
            checked = task.group(3).lower() == "x"
            st.checkbox(
                task.group(4), value=checked,
                key=f"{key_prefix}_check_{line_index}"
            )
        else:
            ordinary.append(line)
    if ordinary:
        st.markdown("\n".join(ordinary))


@st.fragment(run_every=0.5)
def render_active_generation():
    job_id = st.session_state.get("generation_job_id")
    if not job_id:
        return

    with generation_manager.lock:
        job = generation_manager.jobs.get(job_id)
        if job is not None:
            job = job.copy()

    with st.chat_message("assistant", avatar="rosen.png"):
        # Safe lookup using .get() to prevent crashes
        if job.get("error"):
            st.error("Росен had trouble generating a response.")
            with st.expander("Technical error details"):
                st.code(job.get("error"))
            return


        if job.get("text"):
            generation_manager.mark_first_ui(job_id)
            render_response_content(strip_task_actions(job["text"]), f"live_{job_id}")
        else:
            st.write("Росен is thinking...")



    if job["done"]:
        generation_chat_id = st.session_state.get("generation_chat_id")
        if job["text"]:
            with generation_manager.lock:
                latest_job = generation_manager.jobs.get(job_id)
                if latest_job is not None:
                    job = latest_job.copy()
            final_text = apply_task_actions(job["text"])
            timing = {
                "first_text_seconds": job.get("first_text_seconds"),
                "first_ui_seconds": job.get("first_ui_seconds"),
                "api_first_chunk_seconds": job.get("api_first_chunk_seconds"),
                "chunk_processing_seconds": job.get("chunk_processing_seconds"),
                "total_seconds": job.get("total_seconds")
            }

            if generation_chat_id and not st.session_state.get("guest_mode"):
                try:
                    save_message(generation_chat_id, "assistant", final_text, timing=timing)
                except Exception:
                    logging.exception("Could not save Rosen response timing")

            st.session_state.messages.append({
                "role": "assistant",
                "content": final_text,
                "type": "text",
                "timing": timing
            })


        st.session_state.generation_job_id = None
        st.session_state.generation_chat_id = None
        st.rerun()


# ============================================================
# LOGOUT
# ============================================================

def logout():
    st.session_state.guest_mode = False
    st.session_state.force_logged_out = True
    try:
        saved_session = cookie_manager.get("rosen_session")
        if saved_session:
            cookie_manager.delete("rosen_session")
    except (KeyError, Exception):
        pass

    st.session_state.user = None
    st.session_state.messages = []
    st.session_state.current_chat_id = None
    time.sleep(0.5)
    st.rerun()


# ============================================================
# TASK DEADLINES + NOTIFICATIONS
# ============================================================

REMINDER_LEAD_MINUTES = 30


def get_tasks_collection():
    uid = st.session_state.user["uid"]
    return (
        db.collection("users")
        .document(uid)
        .collection("tasks")
    )


def get_events_collection():
    """Calendar events are private to the signed-in user's Firestore account."""
    uid = st.session_state.user["uid"]
    return (
        db.collection("users")
        .document(uid)
        .collection("calendar_events")
    )




def get_user_timezone():
    """The browser's timezone (needs a recent Streamlit); falls back to UTC."""
    try:
        tz_name = st.context.timezone
        if tz_name:
            return ZoneInfo(tz_name)
    except Exception:
        pass
    return timezone.utc


def format_deadline(deadline, tz):
    local = deadline.astimezone(tz)
    return local.strftime("%b %d, %I:%M %p").replace(" 0", " ")


def deadline_suffix(deadline, tz, done):
    if not deadline:
        return ""
    label = format_deadline(deadline, tz)
    if not done and deadline <= datetime.now(timezone.utc):
        return f"  🔴 overdue · {label}"
    return f"  ⏰ {label}"


def get_deadline_reminders(force=False):
    """Upcoming deadlines for unfinished tasks, cached for 60s to save Firestore reads."""
    if st.session_state.get("guest_mode") or not st.session_state.get("user"):
        return []
    cache = st.session_state.get("rosen_reminder_cache")
    now = time.time()
    if cache and not force and now - cache["at"] < 60:
        return cache["items"]

    items = []
    try:
        now_ms = int(now * 1000)
        for doc in get_tasks_collection().stream():
            data = doc.to_dict() or {}
            deadline = data.get("deadline")
            if data.get("done") or deadline is None:
                continue
            due_ms = int(deadline.timestamp() * 1000)
            if due_ms < now_ms:
                continue
            items.append({
                "id": doc.id,
                "text": str(data.get("text", ""))[:140],
                "due": due_ms
            })
    except Exception:
        logging.exception("Could not load deadline reminders")
        items = []

    st.session_state.rosen_reminder_cache = {"at": now, "items": items}
    return items


# Runs inside the page (via a tiny component) and installs ONE checker in the
# parent browser window, so reminders keep working while you move between pages.
REMINDER_SCRIPT = """
<script>
(function () {
  var root = window.parent;
  var doc = root.document;
  root.__rosenReminders = __REMINDERS__;
  if (root.__rosenReminderInstalled) {
    if (root.__rosenCheckReminders) root.__rosenCheckReminders();
    return;
  }
  root.__rosenReminderInstalled = true;

  var code = "(" + function () {
    var LEAD = __LEAD__ * 60 * 1000;
    var shown = {};

    function banner(title, body) {
      try {
        var count = document.querySelectorAll(".rosen-reminder").length;
        var box = document.createElement("div");
        box.className = "rosen-reminder";
        box.style.cssText = "position:fixed;left:50%;transform:translateX(-50%);z-index:999999;max-width:92vw;background:#8b7cff;color:#fff;padding:12px 16px;border-radius:14px;box-shadow:0 6px 24px rgba(0,0,0,.35);font-family:sans-serif;font-size:15px;top:" + (12 + count * 76) + "px;";
        var t = document.createElement("b");
        t.textContent = "⏰ " + title;
        var br = document.createElement("br");
        var p = document.createElement("span");
        p.textContent = body;
        var x = document.createElement("button");
        x.textContent = "Dismiss";
        x.style.cssText = "margin-left:12px;border:0;border-radius:8px;padding:4px 10px;cursor:pointer;";
        x.onclick = function () { box.remove(); };
        box.appendChild(t);
        box.appendChild(br);
        box.appendChild(p);
        box.appendChild(x);
        document.body.appendChild(box);
      } catch (e) {}
    }

    function fire(r) {
      var mins = Math.max(1, Math.round((r.due - Date.now()) / 60000));
      var title = "Task due in " + mins + " min";
      var ok = false;
      try {
        if (window.Notification && Notification.permission === "granted") {
          new Notification(title, { body: r.text, tag: "rosen-" + r.id });
          ok = true;
        }
      } catch (e) {}
      if (!ok) banner(title, r.text);
    }

    function check() {
      var list = window.__rosenReminders || [];
      var now = Date.now();
      for (var i = 0; i < list.length; i++) {
        var r = list[i];
        var key = "rosen_notified_" + r.id + "_" + r.due;
        var seen = !!shown[key];
        try { if (localStorage.getItem(key)) seen = true; } catch (e) {}
        if (seen) continue;
        if (now >= r.due - LEAD && now <= r.due) {
          shown[key] = true;
          try { localStorage.setItem(key, "1"); } catch (e) {}
          fire(r);
        }
      }
    }

    window.__rosenCheckReminders = check;
    setInterval(check, 15000);
    check();
  }.toString() + ")();";

  var s = doc.createElement("script");
  s.textContent = code;
  doc.head.appendChild(s);
})();
</script>
"""


NOTIFY_BUTTON_HTML = """
<div style="font-family: sans-serif; font-size: 14px; display: flex; gap: 10px; align-items: center; flex-wrap: wrap;">
  <button id="rosen-notify-btn" style="padding: 8px 14px; border-radius: 10px; border: 1px solid #8b7cff; background: transparent; color: #8b7cff; cursor: pointer; font-size: 14px;">🔔 Enable notifications</button>
  <span id="rosen-notify-status" style="color: #9a8cff;"></span>
</div>
<script>
(function () {
  var N = window.parent.Notification || window.Notification;
  var btn = document.getElementById("rosen-notify-btn");
  var status = document.getElementById("rosen-notify-status");
  function refresh() {
    if (!N) {
      status.textContent = "This browser does not support notifications.";
      btn.style.display = "none";
    } else if (N.permission === "granted") {
      status.textContent = "Notifications are on.";
      btn.style.display = "none";
    } else if (N.permission === "denied") {
      status.textContent = "Blocked. Allow notifications in your browser's site settings.";
      btn.style.display = "none";
    } else {
      status.textContent = "Not enabled yet.";
    }
  }
  btn.onclick = function () {
    try {
      var p = N.requestPermission();
      if (p && p.then) { p.then(refresh); } else { setTimeout(refresh, 500); }
    } catch (e) { refresh(); }
  };
  refresh();
})();
</script>
"""


def inject_deadline_reminders():
    if st.session_state.get("guest_mode") or not st.session_state.get("user"):
        return
    reminders = get_deadline_reminders()
    payload = json.dumps(reminders, ensure_ascii=False).replace("<", "\\u003c")
    script = (
        REMINDER_SCRIPT
        .replace("__REMINDERS__", payload)
        .replace("__LEAD__", str(REMINDER_LEAD_MINUTES))
    )
    try:
        st.components.v1.html(script, height=0)
    except Exception:
        logging.exception("Could not install deadline reminders")


# ============================================================
# AI TASK INTEGRATION
# ============================================================

TASK_ACTION_PATTERN = re.compile(r"\[\[ROSEN_TASK\]\](.*?)\[\[/ROSEN_TASK\]\]", re.DOTALL)

TASK_INSTRUCTIONS = """HOW TO USE THE USER'S TASKS:
- Use the tasks as context. If the user asks for help (a quiz, a study plan, an explanation) on a broad subject and an active task clearly matches it, focus on that task's specific topic without being asked, and mention that you are doing so.
- Only change tasks when the user clearly asks you to (create/add/save a task, mark/check/tick one off, uncheck/reopen one). Never invent tasks and never complete tasks on your own.
- To change tasks, put one or more action blocks anywhere in your reply, each exactly in this form, with valid JSON and no Markdown fences:
[[ROSEN_TASK]]{"action":"create","text":"Read chapter 4","due":"2026-12-01T18:30"}[[/ROSEN_TASK]]
[[ROSEN_TASK]]{"action":"complete","ref":"T1"}[[/ROSEN_TASK]]
[[ROSEN_TASK]]{"action":"reopen","ref":"T5"}[[/ROSEN_TASK]]
- "due" is optional. Use local time in the format YYYY-MM-DDTHH:MM, it must be in the future, and leave it out if the user gave no deadline. Work out dates like "November 29th" from the current time above.
- Use refs (T1, T2, ...) exactly as listed. If you cannot tell which task the user means, ask instead of guessing.
- The app shows the user a confirmation after your action blocks run, so just reply naturally in a short sentence and never repeat the block text anywhere else."""


def strip_task_actions(text):
    """Hide task action blocks (including half-streamed ones) from the live display."""
    text = TASK_ACTION_PATTERN.sub("", text or "")
    open_at = text.find("[[ROSEN_TASK]]")
    if open_at != -1:
        text = text[:open_at]
    tail = text.rfind("[[")
    if tail != -1 and "[[ROSEN_TASK]]".startswith(text[tail:]):
        text = text[:tail]
    return text.rstrip()


def build_task_context():
    """Describe the user's tasks for the AI. Returns (prompt_text, {ref: {"id", "text"}})."""
    if st.session_state.get("guest_mode") or not st.session_state.get("user"):
        return "TASKS: Unavailable in guest mode; there are no saved tasks.\n\n", {}

    tz = get_user_timezone()
    now_local = datetime.now(tz)
    tz_label = getattr(tz, "key", "UTC")

    docs = []
    try:
        tasks_ref = get_tasks_collection()
        try:
            docs = list(tasks_ref.order_by("created_at", direction=firestore.Query.ASCENDING).stream())
        except Exception:
            docs = list(tasks_ref.stream())
    except Exception:
        logging.exception("Could not load tasks for the AI")

    active, finished = [], []
    for doc in docs:
        data = doc.to_dict() or {}
        data["id"] = doc.id
        (finished if data.get("done") else active).append(data)

    far_future = datetime.max.replace(tzinfo=timezone.utc)
    active.sort(key=lambda t: t.get("deadline") or far_future)
    active = active[:40]
    finished = finished[-10:]

    def clean(value):
        return " ".join(str(value or "").split()).replace("[[", "[ [")[:200]

    def due_text(task):
        deadline = task.get("deadline")
        if not deadline:
            return ""
        text = f" (due {format_deadline(deadline, tz)}"
        if deadline <= datetime.now(timezone.utc):
            text += ", OVERDUE"
        return text + ")"

    ref_map = {}
    lines = [
        "THE USER'S TASKS (live from their Tasks page).",
        f"Current local time: {now_local.strftime('%A, %B %d, %Y %I:%M %p')} ({tz_label}).",
        "",
        "ACTIVE TASKS:",
    ]
    number = 0
    if not active:
        lines.append("(none)")
    for task in active:
        number += 1
        ref = f"T{number}"
        ref_map[ref] = {"id": task["id"], "text": clean(task.get("text"))}
        lines.append(f"{ref}. {clean(task.get('text'))}{due_text(task)}")

    lines += ["", "COMPLETED TASKS (most recent):"]
    if not finished:
        lines.append("(none)")
    for task in finished:
        number += 1
        ref = f"T{number}"
        ref_map[ref] = {"id": task["id"], "text": clean(task.get("text"))}
        lines.append(f"{ref}. {clean(task.get('text'))}{due_text(task)}")

    prompt = "\n".join(lines) + "\n\n" + TASK_INSTRUCTIONS + "\n\n"
    return prompt, ref_map


def run_task_action(action, ref_map, tasks_ref, tz):
    """Run one action from the AI and return a short confirmation line."""
    if not isinstance(action, dict):
        return "⚠️ I couldn't read one of my task actions, so nothing was changed."

    kind = str(action.get("action", "")).strip().lower()
    try:
        if kind == "create":
            text = " ".join(str(action.get("text", "")).split())[:200]
            if not text:
                return "⚠️ I couldn't add a task without a name."
            new_task = {
                "text": text,
                "done": False,
                "deadline": None,
                "created_at": firestore.SERVER_TIMESTAMP
            }
            due_note = ""
            due_raw = action.get("due")
            if due_raw:
                try:
                    due_local = datetime.fromisoformat(str(due_raw).strip())
                except ValueError:
                    return f"⚠️ I didn't add **{text}** because I couldn't read its deadline."
                if due_local.tzinfo is None:
                    due_local = due_local.replace(tzinfo=tz)
                if due_local <= datetime.now(tz):
                    return f"⚠️ I didn't add **{text}** because that deadline is already in the past."
                new_task["deadline"] = due_local.astimezone(timezone.utc)
                due_note = f" · due {format_deadline(new_task['deadline'], tz)}"
            tasks_ref.add(new_task)
            return f"✅ Task added: **{text}**{due_note}"

        if kind in ("complete", "reopen"):
            entry = ref_map.get(str(action.get("ref", "")).strip().upper())
            if not entry:
                return "⚠️ I couldn't find that task, so nothing was changed."
            finished = kind == "complete"
            tasks_ref.document(entry["id"]).update({"done": finished})
            if finished:
                return f"✅ Marked as done: **{entry['text']}**"
            return f"↩️ Moved back to active: **{entry['text']}**"

        return "⚠️ I tried an unknown task action, so nothing was changed."
    except Exception:
        logging.exception("Task action failed")
        return "⚠️ Something went wrong while updating your tasks."


def apply_task_actions(text):
    """Run any [[ROSEN_TASK]] blocks in the AI's reply and return the cleaned text
    with a confirmation line for each action."""
    if st.session_state.get("guest_mode") or not st.session_state.get("user"):
        return TASK_ACTION_PATTERN.sub("", text or "")
    if not text or "[[ROSEN_TASK]]" not in text:
        return text

    ref_map = st.session_state.get("task_ref_map") or {}
    tz = get_user_timezone()
    tasks_ref = get_tasks_collection()

    notes = []
    for raw in TASK_ACTION_PATTERN.findall(text)[:5]:
        try:
            action = json.loads(raw.strip())
        except ValueError:
            action = None
        notes.append(run_task_action(action, ref_map, tasks_ref, tz))

    cleaned = TASK_ACTION_PATTERN.sub("", text)
    cleaned = re.sub(r"\[\[ROSEN_TASK\]\].*$", "", cleaned, flags=re.DOTALL).strip()
    if notes:
        cleaned = (cleaned + "\n\n" + "\n\n".join(notes)).strip()

    st.session_state.pop("rosen_reminder_cache", None)
    return cleaned


# ============================================================
# Tasks (CLOUD PERSISTED PER-USER CHECKLIST + DEADLINES)
# ============================================================

if st.session_state.page == "tasks":
    st.title("Tasks 📝")
    if st.session_state.get("guest_mode"):
        st.info("Tasks are available after you log in. Guest mode does not save task data.")
        if st.button("⬅ Back to Calendar", use_container_width=True, key="guest_tasks_back"):
            st.session_state.page = "calendar"
            st.rerun()
        st.stop()

    user_tasks_ref = get_tasks_collection()
    user_tz = get_user_timezone()
    now_local = datetime.now(user_tz)
    tz_label = getattr(user_tz, "key", "UTC")

    st.markdown("### ＋ Create New Task")
    with st.form(key="rosen_task_form", clear_on_submit=True):
        task_text = st.text_input(
            "Task description",
            label_visibility="collapsed",
            placeholder="What needs to get done next, nephew?..."
        )
        has_deadline = st.checkbox("Set a deadline")
        col_date, col_time = st.columns(2)
        with col_date:
            deadline_date = st.date_input("Due date", value=now_local.date())
        with col_time:
            deadline_time = st.time_input(
                "Due time",
                value=(now_local + timedelta(hours=1)).time().replace(second=0, microsecond=0),
                step=300
            )
        submit_btn = st.form_submit_button("Add Task", use_container_width=True)
        st.caption(f"Deadlines use your timezone: {tz_label}")

    if submit_btn and task_text.strip():
        new_task = {
            "text": task_text.strip(),
            "done": False,
            "deadline": None,
            "created_at": firestore.SERVER_TIMESTAMP
        }
        if has_deadline:
            deadline_dt = datetime.combine(deadline_date, deadline_time, tzinfo=user_tz)
            if deadline_dt <= datetime.now(user_tz):
                st.error("That deadline is already in the past. Pick a later date or time.")
                new_task = None
            else:
                new_task["deadline"] = deadline_dt.astimezone(timezone.utc)
        if new_task is not None:
            user_tasks_ref.add(new_task)
            st.session_state.pop("rosen_reminder_cache", None)
            st.rerun()

    st.divider()
    st.components.v1.html(NOTIFY_BUTTON_HTML, height=50)
    st.caption(
        f"You get a notification {REMINDER_LEAD_MINUTES} minutes before a deadline "
        "while Росен is open in a browser tab."
    )

    try:
        task_docs = list(user_tasks_ref.order_by("created_at", direction=firestore.Query.ASCENDING).stream())
    except Exception:
        task_docs = list(user_tasks_ref.stream())

    active_items = []
    completed_items = []

    for doc in task_docs:
        t_data = doc.to_dict()
        t_data["id"] = doc.id
        if t_data.get("done", False):
            completed_items.append(t_data)
        else:
            active_items.append(t_data)

    far_future = datetime.max.replace(tzinfo=timezone.utc)
    active_items.sort(key=lambda t: t.get("deadline") or far_future)

    col_active, col_done = st.columns(2)

    with col_active:
        st.markdown("#### ⏳ Active Tasks")
        if not active_items:
            st.caption("No pending items. Everything is clean!")

        for item in active_items:
            row_check, row_delete = st.columns([0.85, 0.15])
            label = item["text"] + deadline_suffix(item.get("deadline"), user_tz, False)
            with row_check:
                if st.checkbox(label, value=False, key=f"task_{item['id']}"):
                    user_tasks_ref.document(item["id"]).update({"done": True})
                    st.session_state.pop("rosen_reminder_cache", None)
                    st.rerun()
            with row_delete:
                if st.button("🗑", key=f"delete_task_{item['id']}", help="Delete task"):
                    user_tasks_ref.document(item["id"]).delete()
                    st.session_state.pop("rosen_reminder_cache", None)
                    st.rerun()

    with col_done:
        st.markdown("#### ✅ Completed")
        if not completed_items:
            st.caption("Finished tasks will appear here.")

        for item in completed_items:
            row_check, row_delete = st.columns([0.85, 0.15])
            label = f"~~{item['text']}~~" + deadline_suffix(item.get("deadline"), user_tz, True)
            with row_check:
                if not st.checkbox(label, value=True, key=f"task_{item['id']}"):
                    user_tasks_ref.document(item["id"]).update({"done": False})
                    st.session_state.pop("rosen_reminder_cache", None)
                    st.rerun()
            with row_delete:
                if st.button("🗑", key=f"delete_task_{item['id']}", help="Delete task"):
                    user_tasks_ref.document(item["id"]).delete()
                    st.session_state.pop("rosen_reminder_cache", None)
                    st.rerun()

    st.write("")
    if st.button("⬅ Back to Calendar", use_container_width=True, key="tasks_back"):
        st.session_state.page = "calendar"
        st.rerun()
    st.stop()

# ============================================================
# SIDEBAR
# ============================================================

# Start with the Streamlit sidebar closed on the first authenticated page load.
if "rosen_sidebar_initialised" not in st.session_state:
    st.session_state.rosen_sidebar_initialised = False

try:
    st.components.v1.html("""
    <script>
    (function () {
      const doc = window.parent.document;
      const root = window.parent;
      if (root.__rosenSidebarUXInstalled) return;
      root.__rosenSidebarUXInstalled = true;
      const isMobile = () => root.matchMedia('(max-width: 768px)').matches;
      const closeSidebar = () => {
        const sidebar = doc.querySelector('[data-testid="stSidebar"]');
        if (!sidebar) return;
        const close = sidebar.querySelector('button[aria-label="Close sidebar"]')
          || doc.querySelector('button[data-testid="stSidebarCollapseButton"]');
        if (close) close.click();
      };
      // Only close after actual navigation/chat selection, not when opening an expander.
      doc.addEventListener('click', function (event) {
        const button = event.target.closest('[data-testid="stSidebar"] button');
        if (!button) return;
        const label = (button.innerText || button.getAttribute('aria-label') || '').trim();
        if (/Library|Update Log|New Chat|Back to Chat|Log out|Delete chat/i.test(label)) {
          root.setTimeout(closeSidebar, 300);
        }
      }, true);
    })();
    </script>
    """, height=0)
except Exception:
    pass

with st.sidebar:
    st.image("rosen.png", width=112)
    st.subheader("Росен AI")
    is_guest = st.session_state.get("guest_mode", False)
    st.caption("Guest mode · chats are not saved" if is_guest else st.session_state.user.get("email", ""))
    st.divider()

    if st.button("🗓️Calendar", use_container_width=True, key="nav_calendar"):
        st.session_state.page = "calendar"
        st.rerun()
    if st.button("📝 Tasks", use_container_width=True, key="calendar_manage_tasks"):
        st.session_state.page = "tasks"
        st.rerun()
    if st.button("📜  Update Log", use_container_width=True, key="nav_update_log"):
        st.session_state.page = "update_log"
        st.rerun()
    if st.button("＋  New Chat", use_container_width=True, key="nav_new_chat"):
        st.session_state.messages = []
        st.session_state.current_chat_id = None
        st.session_state.page = "chat"
        st.rerun()

    st.divider()
    with st.expander("Saved Chats", expanded=False):
        if is_guest:
            st.info("In guest mode, chats are not saved.")
        else:
            try:
                saved_chats = get_saved_chats()
                if not saved_chats:
                    st.caption("No saved chats yet.")
                for chat in saved_chats:
                    cols = st.columns([0.8, 0.2])
                    with cols[0]:
                        if st.button(chat["title"], key=f'load_{chat["id"]}', use_container_width=True):
                            load_chat(chat["id"])
                            st.session_state.page = "chat"
                            st.rerun()
                    with cols[1]:
                        with st.popover("⋮", use_container_width=True):
                            st.write(f"**{chat['title']}**")
                            if st.button("Delete chat", key=f'delete_{chat["id"]}', use_container_width=True):
                                delete_chat(chat["id"])
                                st.rerun()
            except Exception:
                st.caption("Saved chats could not be loaded.")

    st.divider()
    if st.button("↪  " + ("Exit Guest Mode" if is_guest else "Log out"), use_container_width=True, key="nav_logout"):
        logout()

# Collapse the sidebar once per authenticated session. This is intentionally
# performed after rendering the sidebar so Streamlit's own control is available.
if not st.session_state.rosen_sidebar_initialised:
    try:
        st.components.v1.html("""
        <script>
        (function () {
          const doc = window.parent.document;
          const sidebar = doc.querySelector('[data-testid="stSidebar"]');
          if (!sidebar) return;
          const close = sidebar.querySelector('button[aria-label="Close sidebar"]')
            || doc.querySelector('button[data-testid="stSidebarCollapseButton"]');
          if (close) close.click();
        })();
        </script>
        """, height=0)
        st.session_state.rosen_sidebar_initialised = True
    except Exception:
        pass


# ============================================================
# DEADLINE NOTIFICATIONS (runs on every page)
# ============================================================

inject_deadline_reminders()


# ============================================================
# LIBRARY (INTENTIONALLY EMPTY FOR NOW)
# ============================================================

if st.session_state.page == "library":
    st.title("Library")
    st.caption("Your Library will be available here in a future update.")
    if st.button("⬅ Back to Chat", use_container_width=True, key="library_back"):
        st.session_state.page = "chat"
        st.rerun()
    st.stop()


# ============================================================
# CALENDAR + SCHEDULES
# ============================================================

if st.session_state.page == "calendar":
    st.title("🗓️ Calendar v2.0c")
    if st.session_state.get("guest_mode") or not st.session_state.get("user"):
        st.info("Calendar schedules are saved to your account. Log in to create and sync events.")
        if st.button("⬅ Back to Chat", use_container_width=True, key="guest_calendar_back"):
            st.session_state.page = "chat"
            st.rerun()
        st.stop()

    user_tz = get_user_timezone()
    today_local = datetime.now(user_tz).date()
    current_user_email = st.session_state.user.get("email", "").lower()
    
    # Find Monday of the current week
    current_monday = today_local - timedelta(days=today_local.weekday())
    
    if "calendar_view_monday" not in st.session_state:
        st.session_state.calendar_view_monday = current_monday
    if "calendar_selected_date" not in st.session_state:
        st.session_state.calendar_selected_date = today_local

    event_ref = get_events_collection()
    task_ref = get_tasks_collection()

    calendar_tab, schedule_tab = st.tabs(["📅 Calendar", "＋ Schedule"])

    with schedule_tab:
        st.markdown("### Create a schedule")
        with st.form("rosen_calendar_event_form", clear_on_submit=True):
            event_title = st.text_input("Event title", placeholder="e.g. Biology 111")
            event_date = st.date_input("Date", value=today_local, key="calendar_new_date")
            start_col, end_col = st.columns(2)
            with start_col:
                event_start = st.time_input("Starts", value=datetime.now(user_tz).replace(second=0, microsecond=0).time(), key="calendar_new_start")
            with end_col:
                event_end = st.time_input("Ends", value=(datetime.now(user_tz) + timedelta(hours=1)).replace(second=0, microsecond=0).time(), key="calendar_new_end")
            
            repeat_type = st.selectbox(
                "Repeat", 
                ["Does not repeat", "Daily", "Weekly", "Monthly", "Yearly"],
                index=0
            )

            recur_interval = 1
            end_mode = "Never"
            end_date_val = today_local + timedelta(days=90)
            end_occurrences = 16

            if repeat_type != "Does not repeat":
                with st.expander("⚙️ Custom Recurrence Settings", expanded=True):
                    c1, c2 = st.columns(2)
                    with c1:
                        recur_interval = st.number_input("Repeat every", min_value=1, max_value=99, value=1, step=1)
                    with c2:
                        unit_label = {
                            "Daily": "day(s)", 
                            "Weekly": "week(s)", 
                            "Monthly": "month(s)", 
                            "Yearly": "year(s)"
                        }[repeat_type]
                        st.markdown(f"<p style='padding-top: 28px; margin: 0;'>{unit_label}</p>", unsafe_allow_html=True)

                    st.markdown("**Ends**")
                    end_mode = st.radio(
                        "Ends condition", 
                        ["Never", "On date", "After occurrences"], 
                        label_visibility="collapsed",
                        horizontal=True
                    )

                    if end_mode == "On date":
                        end_date_val = st.date_input("End date", value=today_local + timedelta(days=90))
                    elif end_mode == "After occurrences":
                        end_occurrences = st.number_input("Number of occurrences", min_value=1, max_value=365, value=16, step=1)
            
            event_notes = st.text_area("Notes (optional)", max_chars=500)
            save_event = st.form_submit_button("Save to Calendar", use_container_width=True)

        if save_event:
            if not event_title.strip():
                st.error("Give this event a title first.")
            else:
                start_local_base = datetime.combine(event_date, event_start, tzinfo=user_tz)
                end_local_base = datetime.combine(event_date, event_end, tzinfo=user_tz)
                if end_local_base <= start_local_base:
                    st.error("The end time must be later than the start time.")
                else:
                    generated_starts = []
                    generated_ends = []
                    
                    if repeat_type == "Does not repeat":
                        generated_starts.append(start_local_base)
                        generated_ends.append(end_local_base)
                    else:
                        cur_start = start_local_base
                        cur_end = end_local_base
                        max_safety_limit = 365
                        count = 0
                        
                        while count < max_safety_limit:
                            if end_mode == "After occurrences" and count >= end_occurrences:
                                break
                            if end_mode == "On date" and cur_start.date() > end_date_val:
                                break
                                
                            generated_starts.append(cur_start)
                            generated_ends.append(cur_end)
                            count += 1
                            
                            if repeat_type == "Daily":
                                cur_start += timedelta(days=recur_interval)
                                cur_end += timedelta(days=recur_interval)
                            elif repeat_type == "Weekly":
                                cur_start += timedelta(weeks=recur_interval)
                                cur_end += timedelta(weeks=recur_interval)
                            elif repeat_type == "Monthly":
                                month = cur_start.month + recur_interval
                                year = cur_start.year + (month - 1) // 12
                                month = (month - 1) % 12 + 1
                                day = min(cur_start.day, calendar_module.monthrange(year, month)[1])
                                
                                dur = cur_end - cur_start
                                cur_start = cur_start.replace(year=year, month=month, day=day)
                                cur_end = cur_start + dur
                            elif repeat_type == "Yearly":
                                dur = cur_end - cur_start
                                try:
                                    cur_start = cur_start.replace(year=cur_start.year + recur_interval)
                                except ValueError:
                                    cur_start = cur_start.replace(year=cur_start.year + recur_interval, day=28)
                                cur_end = cur_start + dur

                    for s_dt, e_dt in zip(generated_starts, generated_ends):
                        event_ref.add({
                            "title": event_title.strip()[:120],
                            "notes": event_notes.strip()[:500],
                            "start": s_dt.astimezone(timezone.utc),
                            "end": e_dt.astimezone(timezone.utc),
                            "created_at": firestore.SERVER_TIMESTAMP,
                        })
                    
                    st.session_state.calendar_view_monday = event_date - timedelta(days=event_date.weekday())
                    st.success(f"Successfully added {len(generated_starts)} event instance(s) to your calendar!")
                    st.rerun()

    with calendar_tab:
        # Week Navigation Header
        current_monday = st.session_state.calendar_view_monday
        current_sunday = current_monday + timedelta(days=6)

        nav_prev, nav_title, nav_next, nav_today = st.columns([1, 4, 1, 1])
        with nav_prev:
            if st.button("◀ Prev", key="calendar_prev_week", use_container_width=True):
                st.session_state.calendar_view_monday = current_monday - timedelta(weeks=1)
                st.rerun()
        with nav_title:
            date_range_str = f"{current_monday.strftime('%B %d')} – {current_sunday.strftime('%B %d, %Y')}"
            st.markdown(f"<h3 style='text-align: center; margin: 0;'>{date_range_str}</h3>", unsafe_allow_html=True)
        with nav_next:
            if st.button("Next ▶", key="calendar_next_week", use_container_width=True):
                st.session_state.calendar_view_monday = current_monday + timedelta(weeks=1)
                st.rerun()
        with nav_today:
            if st.button("Today", key="calendar_today_week", use_container_width=True):
                today = datetime.now(user_tz).date()
                st.session_state.calendar_view_monday = today - timedelta(days=today.weekday())
                st.rerun()

        # Fetch own events and tasks for the 7-day window
        week_start_date = current_monday
        week_end_date = current_sunday
        week_start_utc = datetime.combine(week_start_date, datetime.min.time(), tzinfo=user_tz).astimezone(timezone.utc)
        week_end_utc = datetime.combine(week_end_date, datetime.max.time(), tzinfo=user_tz).astimezone(timezone.utc)

        try:
            event_docs = list(event_ref\
                .where("start", ">=", week_start_utc)\
                .where("start", "<=", week_end_utc)\
                .stream())
            task_docs = list(task_ref.stream())
        except Exception:
            logging.exception("Could not load calendar data")
            event_docs, task_docs = [], []

        events = []
        for doc in event_docs:
            data = doc.to_dict() or {}
            start = data.get("start")
            if start:
                events.append({"id": doc.id, **data, "start_local": start.astimezone(user_tz)})

        # Fetch shared calendar events overlapping this week
        shared_with_me = []
        try:
            shared_shares = db.collection("calendar_shares")\
                .where("recipient_email", "==", current_user_email)\
                .stream()

            own_event_ids = {e["id"] for e in events}

            for share_doc in shared_shares:
                try:
                    s_data = share_doc.to_dict() or {}
                    shared_with_me.append({"ref": share_doc.reference, **s_data})

                    owner_email = s_data.get("owner_email", "")
                    if not owner_email or owner_email == current_user_email:
                        continue

                    s_start = datetime.fromisoformat(s_data["start_date"]).date()
                    s_end = datetime.fromisoformat(s_data["end_date"]).date()

                    if s_start > week_end_date or s_end < week_start_date:
                        continue

                    # Only fetch events inside the shared dates, never the whole week.
                    overlap_start = max(week_start_date, s_start)
                    overlap_end = min(week_end_date, s_end)
                    share_start_utc = datetime.combine(overlap_start, datetime.min.time(), tzinfo=user_tz).astimezone(timezone.utc)
                    share_end_utc = datetime.combine(overlap_end, datetime.max.time(), tzinfo=user_tz).astimezone(timezone.utc)

                    # Share docs store the owner's UID; legacy docs created before
                    # the UID fix are resolved once by email and patched in place.
                    owner_uid = s_data.get("owner_uid")
                    if not owner_uid:
                        try:
                            owner_uid = auth.get_user_by_email(owner_email).uid
                            share_doc.reference.set({"owner_uid": owner_uid}, merge=True)
                        except Exception:
                            logging.exception("Could not resolve calendar share owner %s", owner_email)
                            continue

                    owner_events = db.collection("users").document(owner_uid).collection("calendar_events")\
                        .where("start", ">=", share_start_utc)\
                        .where("start", "<=", share_end_utc)\
                        .stream()

                    for ev in owner_events:
                        if ev.id in own_event_ids:
                            continue
                        e_dict = ev.to_dict()
                        e_dict["id"] = ev.id
                        e_dict["is_shared"] = True
                        e_dict["owner"] = owner_email
                        start_dt = e_dict.get("start")
                        if start_dt:
                            e_dict["start_local"] = start_dt.astimezone(user_tz)
                            events.append(e_dict)
                            own_event_ids.add(ev.id)
                except Exception:
                    logging.exception("Could not process calendar share %s", share_doc.id)
        except Exception:
            logging.exception("Could not load shared calendar events")

        tasks = []
        for doc in task_docs:
            data = doc.to_dict() or {}
            due = data.get("deadline")
            if due and not data.get("done"):
                tasks.append({"id": doc.id, **data, "due_local": due.astimezone(user_tz)})

        days_of_week = ["MON", "TUE", "WED", "THU", "FRI", "SAT", "SUN"]
        cols = st.columns(7)

        for i, col in enumerate(cols):
            day_date = current_monday + timedelta(days=i)
            is_today = day_date == datetime.now(user_tz).date()
            
            with col:
                header_color = "#8b7cff" if is_today else "inherit"
                st.markdown(
                    f"<div style='text-align: center; padding: 6px; border-bottom: 2px solid rgba(140, 130, 190, 0.2);'>"
                    f"<div style='font-size: 11px; font-weight: bold; opacity: 0.7;'>{days_of_week[i]}</div>"
                    f"<div style='font-size: 18px; font-weight: bold; color: {header_color};'>{day_date.day}</div>"
                    f"</div>",
                    unsafe_allow_html=True
                )
                
                with st.container(height=350):
                    day_events = sorted(
                        [e for e in events if e["start_local"].date() == day_date],
                        key=lambda e: e["start_local"]
                    )
                    day_tasks = sorted(
                        [t for t in tasks if t["due_local"].date() == day_date],
                        key=lambda t: t["due_local"]
                    )
                    if not day_events and not day_tasks:
                        st.caption("No events")
                    
                    for event in day_events:
                        start_t = event["start_local"].strftime("%I:%M %p").lstrip("0")
                        
                        if event.get("is_shared"):
                            owner_short = event["owner"].split("@")[0]
                            st.markdown(f"👥 **{event.get('title', '')}**\n`{start_t} (via {owner_short})`")
                        else:
                            cols_event = st.columns([0.8, 0.2])
                            with cols_event[0]:
                                st.markdown(f"📅 **{event.get('title', '')}**\n`{start_t}`")
                            with cols_event[1]:
                                if st.button("🚮", key=f"del_ev_{event['id']}", help="Delete event"):
                                    event_ref.document(event["id"]).delete()
                                    st.rerun()
                                    
                    for task in day_tasks:
                        due_t = task["due_local"].strftime("%I:%M %p").lstrip("0")
                        st.markdown(f"⏰ **{task.get('text', '')}**\n`Due {due_t}`")

        st.divider()
        with st.expander("🤝 Share Calendar Access", expanded=False):
            with st.form("share_calendar_form"):
                recipient = st.text_input("Recipient Email", placeholder="john.doe@gmail.com")
        
                c_s1, c_s2 = st.columns(2)
                with c_s1:
                    share_start = st.date_input("Share From Date", value=today_local)
                with c_s2:
                    share_end = st.date_input("Share To Date", value=today_local)
            
                send_share_btn = st.form_submit_button("Grant Access", use_container_width=True)
        
        if locals().get("send_share_btn") and send_share_btn:
            recipient_clean = recipient.strip().lower()
            if not recipient_clean or "@" not in recipient_clean:
                st.error("Please enter a valid email address.")
            elif share_end < share_start:
                st.error("End date cannot be earlier than start date.")
            elif recipient_clean == current_user_email:
                st.error("That's your own email — no need to share with yourself.")
            else:
                try:
                    recipient_record = auth.get_user_by_email(recipient_clean)
                except Exception:
                    recipient_record = None

                if recipient_record is None:
                    st.error("No Rosen account found with that email. Ask them to create an account first.")
                else:
                    # Replace any earlier share with this person so only one exists.
                    try:
                        previous_shares = db.collection("calendar_shares")\
                            .where("owner_email", "==", current_user_email)\
                            .where("recipient_email", "==", recipient_clean)\
                            .stream()
                        for old_doc in previous_shares:
                            old_doc.reference.delete()
                    except Exception:
                        logging.exception("Could not clear previous calendar share")

                    db.collection("calendar_shares").add({
                        "owner_email": current_user_email,
                        "owner_uid": st.session_state.user["uid"],
                        "recipient_email": recipient_clean,
                        "recipient_uid": recipient_record.uid,
                        "start_date": share_start.isoformat(),
                        "end_date": share_end.isoformat(),
                        "created_at": firestore.SERVER_TIMESTAMP,
                    })
                    st.success(f"Successfully shared calendar ({share_start} to {share_end}) with {recipient_clean}!")
                    st.rerun()

        with st.expander("🤝 Manage Sharing", expanded=False):
            try:
                granted_shares = list(db.collection("calendar_shares")\
                    .where("owner_email", "==", current_user_email)\
                    .stream())
            except Exception:
                logging.exception("Could not load granted calendar shares")
                granted_shares = []

            st.markdown("**Access you granted**")
            granted_by_recipient = {}
            for share_doc in granted_shares:
                g_data = share_doc.to_dict() or {}
                granted_by_recipient.setdefault(g_data.get("recipient_email", "Unknown"), []).append((share_doc, g_data))

            if not granted_by_recipient:
                st.caption("You have not shared your calendar with anyone yet.")

            for g_recipient, g_items in granted_by_recipient.items():
                g_ranges = []
                for _, g_data in g_items:
                    try:
                        g_from = datetime.fromisoformat(g_data.get("start_date", "")).strftime("%b %d")
                        g_to = datetime.fromisoformat(g_data.get("end_date", "")).strftime("%b %d, %Y")
                        g_ranges.append(f"{g_from} – {g_to}")
                    except (TypeError, ValueError):
                        g_ranges.append("unknown dates")
                g_ranges = list(dict.fromkeys(g_ranges))

                share_cols = st.columns([0.8, 0.2])
                with share_cols[0]:
                    st.markdown(f"👥 **{g_recipient}**\n`{'; '.join(g_ranges)}`")
                with share_cols[1]:
                    if st.button("🚮", key=f"del_share_{g_recipient}", help="Revoke all access for this person"):
                        for old_doc, _ in g_items:
                            old_doc.reference.delete()
                        st.rerun()

            st.markdown("**Calendars shared with you**")
            incoming_by_owner = {}
            for share in shared_with_me:
                s_owner = share.get("owner_email", "")
                if s_owner and s_owner != current_user_email:
                    incoming_by_owner.setdefault(s_owner, []).append(share)

            if not incoming_by_owner:
                st.caption("Nobody has shared their calendar with you yet.")

            for s_owner, s_items in incoming_by_owner.items():
                s_ranges = []
                for share in s_items:
                    try:
                        s_from = datetime.fromisoformat(share.get("start_date", "")).strftime("%b %d")
                        s_to = datetime.fromisoformat(share.get("end_date", "")).strftime("%b %d, %Y")
                        s_ranges.append(f"{s_from} – {s_to}")
                    except (TypeError, ValueError):
                        s_ranges.append("unknown dates")
                s_ranges = list(dict.fromkeys(s_ranges))

                share_cols = st.columns([0.8, 0.2])
                with share_cols[0]:
                    st.markdown(f"👥 **{s_owner}**\n`{'; '.join(s_ranges)}`")
                with share_cols[1]:
                    if st.button("🚮", key=f"del_incoming_{s_owner}", help="Remove this calendar from yours"):
                        for s_item in s_items:
                            s_item["ref"].delete()
                        st.rerun()

    st.stop()



# ============================================================
# UPDATE LOG
# ============================================================

if st.session_state.page == "update_log":
    st.image("rosen.png", width=150)
    st.title("Rosen.APP Update Log")
    if st.button("⬅ Back to Chat", use_container_width=True):
        st.session_state.page = "chat"
        st.rerun()
    st.markdown("""

# 🟢 ROSEN AI — PAST UPDATES

## **Version 2.5w — Cloud Development**
- Continued development of Rosen's cloud-based website.
- Improved the web interface and AI integration.
- Developed cloud-based image generation.

---

## **Version 2.6w — Image Generation Fixes**
- Fixed a bug that caused code or trace text to appear instead of generated images.
- Improved image generation reliability.
- Integrated Firebase storage for generated images.

---

## **Version 2.7w — Mobile Functionality Improvements**
- Fixed mobile image rotation issues.
- Fixed problems with deleting chats and starting new conversations.
- Improved update log opening and closing behavior.

---

## **Version 2.7.5w — Performance Improvements**
- Integrated Groq for AI text generation.
- Improved cloud-based response generation.

---

## **Version 2.9w — Memory Management 1**
- Introduced persistent AI memory functionality.
- Developed memory storage using Firebase Firestore.
- Improved Rosen's ability to remember information between conversations.

---

## **Version 2.9.5w Emergency Bug Fix 1 — Update Log**
**Release Date:** October 23, 2026

- Fixed the update log.
- Prepared the update log for transfer to Rosen's actual website.
- Began consolidating past updates and future development plans.

---

## **Version 2.8w - Mobile UI Improvements**
**Release Date:** November 4th, 2026

- Revamped the UI
- Made the app more accessible on mobile
- Improved layout, spacing, and buttons; added a Library button (WIP for 3.3w)

---

## **Version 3.2w — Massive UI Additions**
**Release Date:** November 9th, 2026
- 3.2.1w: Introduced **Interactive Checklists**
- 3.2.2w: Added **interactive cards and data tables**.
- 3.2.3w: Introduced **progress bars** and other interactive elements.
- 3.2.4w: Smoothed out **Interface Corners**
- 3.2.5w: Added **Clickable Buttons** and **Improved Responsiveness**
- 3.2.6w: Made UI Interactions feel **Faster**
- 3.2.7w: Improved response rendering + screenshot formatting

---

## **Version 3.3w — Guests**
**Release Date:** November 9th, 2026

- Introduced **temporary chats** and guest mode with no sign-in that are not saved to storage.
- Library button was reworked into the Calendar (3.4w).

---

## **Version 3.4w — AI Productivity Tools**
**Release Date:** November 9th, 2026

- Created task lists and reminders.
- Introduced schedules and the Calendar. (v1.0c)
- Supported document summarization and question answering.
- Allowed users to upload PDFs, Word documents, and other supported files.


# 🟡 ROSEN AI — CURRENT UPDATES

---

## **Version 2.0c - Calendar Update 1**
**Expected Release:** November 11th, 2026

- Rework the calendar UI to be an open visualization of each day's tasks.
- Add the functionality to view calendar in a week, month, or only a day.
- Add deadlines and recurring events to the schedule
- Introduced **shared calendar access** — share your calendar with family by email for a chosen date range.
- Fixed sharing so only the shared dates appear, and either person can review or remove access.

---

## **Version 2.99w — Final Bug Fixes**
**Expected Release:** November 16th, 2026

- Fix remaining bugs before the phone release.
- Stabilize existing features.
- Test the application and prepare for release.
- Optimize and fix issues with 3.2w - 3.4w

---

# 🔵 ROSEN AI — FUTURE UPDATES

---

## **Version 3.0M — Official Phone Release**
> **Note:** Instead of w for Website Version, Mobile Version will have a capital M.

> **Expected Release:** December 1, 2026

- Officially release Rosen for phones.
- Deliver a polished mobile experience.
- Make Rosen accessible to family members through mobile devices.

---

## **Version 3.1w/M — Post-Release Bug Fixes**
**Expected Release:** TBD

- Address issues discovered after the 3.0w release.
- Improve stability and reliability.
- Fix bugs reported after launch.

---

## **Version 3.5w/M — Rosen Voice**
**Expected Release:** TBD

- Introduce **speech-to-text functionality**.
- Allow users to record their voice and send spoken input to Rosen as text.
- Provide a voice-input experience similar to ChatGPT and Gemini.

---

## **Version 3.5.5w/M - Bug Fix Reservation**
**Expected Release:** After Version 3.5w/M

- Reserving space and time for bug fixing and troubleshooting.
- Reserving space and time for optimization

---

## **Version 3.6w — Custom Personalities**
**Expected Release:** TBD

- Allow users to **choose Rosen's conversational personality**.
- Introduce customizable interaction styles.
- Allow users to select their preferred way of interacting with Rosen.
- Possible to be canceled.

---

""")
    if st.button("← Back to Chat", use_container_width=True):
        st.session_state.page = "chat"
        st.rerun()
    st.stop()


# ============================================================
# ROSEN CHAT
# ============================================================

st.title("Росен AI")
st.caption("Your AI assistant · v3.2w Cloud")

if st.session_state.user and "readme_checked" not in st.session_state:
    st.session_state.is_first_login = check_and_mark_first_login()
    st.session_state.readme_checked = True

if st.session_state.get("is_first_login"):
    st.info("""
    ### 📖 Important Message from Uncle Росен & Maxim
    
    Welcome to the app, nephew! To keep things running smoothly and completely free for our family, please obey these rules:
    
    1. **Clean up old workspaces:** You are strictly limited to **8 active chats** maximum. Please regularly delete your old or unused chats via the sidebar options to conserve database storage.
    2. **Keep it concise:** Try to write short, clear messages that get straight to the point without using unnecessary tokens.
    
    *Click the sidebar menu to get started or type your first message below!*
    """)


# ============================================================
# DISPLAY EXISTING MESSAGES
# ============================================================


for message_index, message in enumerate(st.session_state.messages):
    with st.chat_message(message["role"], avatar=("rosen.png" if message["role"] == "assistant" else None)):
        if message.get("type") == "image":
            image = message.get("image")
            if image is not None:
                st.image(image, use_container_width=True)
                st.download_button(
                    "Download image",
                    data=image,
                    file_name="rosen-image.png",
                    mime="image/png",
                    on_click="ignore",
                    key=f"download_{message_index}"
                )
            else:
                render_response_content(message["content"], f"message_{message_index}")

        elif message.get("type") == "screenshots":
            images = message.get("images", [])
            names = message.get("image_names", [])
            if message.get("content"):
                render_response_content(message["content"], f"message_{message_index}")
            
            image_items = [
                (i, item, names[i] if i < len(names) else f"image_{i + 1}.jpg")
                for i, item in enumerate(images)
                if (names[i] if i < len(names) else "file").lower().endswith((".png", ".jpg", ".jpeg"))
            ]
            if image_items:
                st.markdown("**Attachments**")
                for row_start in range(0, len(image_items), 2):
                    image_cols = st.columns(2)
                    for image_col, (original_index, image_bytes, filename) in zip(image_cols, image_items[row_start:row_start + 2]):
                        with image_col:
                            st.image(image_bytes, use_container_width=True)
                            st.caption(filename)
                            st.download_button(
                                "Download",
                                data=image_bytes,
                                file_name=filename,
                                mime="image/jpeg" if filename.lower().endswith((".jpg", ".jpeg")) else "image/png",
                                key=f"attachment_download_{message_index}_{original_index}",
                                use_container_width=True,
                            )
            non_image_names = [
                name for name in names
                if not name.lower().endswith((".png", ".jpg", ".jpeg"))
            ]
            for filename in non_image_names:
                st.caption(f"📁 Attached file: {filename}")

        else:
            render_response_content(message["content"], f"message_{message_index}")

        timing = message.get("timing")
        if message["role"] == "assistant" and timing:
            first_text = timing.get("first_text_seconds")
            first_ui = timing.get("first_ui_seconds")
            total = timing.get("total_seconds")
            timing_parts = []
            if first_text is not None:
                timing_parts.append(f"First text: {first_text:.2f}s")
            if first_ui is not None:
                timing_parts.append(f"Visible in chat: {first_ui:.2f}s")
            if total is not None:
                timing_parts.append(f"Total: {total:.2f}s")
            if timing_parts:
                st.caption("⚡ " + " · ".join(timing_parts))


# ============================================================
# CHAT INPUT
# ============================================================

chat_input = st.chat_input(
    "Message Росен or attach files/screenshots",
    accept_file="multiple",
    file_type=["png", "jpg", "jpeg", "txt", "py", "csv", "json", "pdf"]
)

if chat_input:
    user_message = chat_input.text.strip()
    uploaded_files = chat_input.files
else:
    user_message = ""
    uploaded_files = []


if user_message or uploaded_files:
    if not user_message and uploaded_files:
        user_message = "Please analyze the attached file(s)."

    if st.session_state.current_chat_id is None and not st.session_state.get("guest_mode"):
        st.session_state.current_chat_id = create_chat(user_message)

    chat_id = st.session_state.current_chat_id

    if uploaded_files:
        file_data = [file.getvalue() for file in uploaded_files]
        file_names = [file.name for file in uploaded_files]

        st.session_state.messages.append({
            "role": "user",
            "content": user_message,
            "type": "screenshots",
            "images": file_data,
            "image_names": file_names
        })

        processed_attachments = []
        for i, file_bytes in enumerate(file_data):
            name = file_names[i].lower()
            if name.endswith((".png", ".jpg", ".jpeg")):
                processed_attachments.append(prepare_screenshot_for_storage(file_bytes))
            else:
                # Text/code files can be stored as raw bytes / text directly
                processed_attachments.append(file_bytes)

        if chat_id and not st.session_state.get("guest_mode"):
            save_message(
                chat_id,
                "user",
                user_message,
                screenshots=processed_attachments,
                screenshot_names=file_names
            )

    else:
        st.session_state.messages.append({
            "role": "user",
            "content": user_message
        })
        if chat_id and not st.session_state.get("guest_mode"):
            save_message(chat_id, "user", user_message)

    with st.chat_message("user"):
        if user_message:
            st.markdown(clean_latex_for_streamlit(user_message))
        live_images = [f for f in uploaded_files if f.name.lower().endswith((".png", ".jpg", ".jpeg"))]
        for row_start in range(0, len(live_images), 2):
            live_cols = st.columns(2)
            for live_col, live_file in zip(live_cols, live_images[row_start:row_start + 2]):
                with live_col:
                    st.image(live_file, use_container_width=True)
                    st.caption(live_file.name)
        for uploaded_file in uploaded_files:
            if not uploaded_file.name.lower().endswith((".png", ".jpg", ".jpeg")):
                st.caption(f"📁 Attached file: {uploaded_file.name}")

    memory_action_notice = None
    if not uploaded_files and user_message:
        memory_action_notice = process_memory_command(user_message)

    conversation = ROSEN_PERSONALITY + "\n\n" + ROSEN_UI_INSTRUCTIONS + "\n\n"
    saved_memory = load_user_memory()
    if saved_memory:
        conversation += (
            "PERSONAL MEMORY FOR THE CURRENT SIGNED-IN USER:\n"
            + "\n".join(f"- {item}" for item in saved_memory)
            + "\n\n"
        )

    if memory_action_notice:
        conversation += "MEMORY ACTION RESULT: " + memory_action_notice + "\n\n"

    task_prompt, task_refs = build_task_context()
    st.session_state.task_ref_map = task_refs
    conversation += task_prompt

    for message in st.session_state.messages:
        conversation += f'{message["role"]}: {message["content"]}\n'

    if not uploaded_files and is_quiz_request(user_message):
        conversation += "\nQUIZ MODE (mandatory for this request): The user explicitly asked to be quizzed. " \
            "Create a compact interactive multiple-choice quiz about the topic they named. " \
            "If they only named a broad subject (or no subject), check their ACTIVE TASKS and, when one clearly matches, " \
            "quiz them on that task's specific topic instead of the broad subject. " \
            "Return ONLY this exact structure, with valid JSON and no Markdown fences or extra text: " \
            "[[ROSEN_QUIZ]]{\"title\":\"Short quiz title\",\"questions\":[" \
            "{\"question\":\"Question text\",\"options\":[\"A\",\"B\",\"C\",\"D\"]," \
            "\"answer\":\"Exact correct option text\",\"explanation\":\"Brief explanation\"}]}[[/ROSEN_QUIZ]]. " \
            "Create 5 questions by default, one correct answer each, with plausible distractors. " \
            "Do not reveal answers before the user submits. Keep questions age-appropriate and educational.\n\n"

    if (
        not uploaded_files
        and user_message
        and not memory_action_notice
        and should_check_implicit_memory(user_message)
        and not st.session_state.get("guest_mode")
        and st.session_state.get("user", {}).get("uid")
    ):
        # Only pass the actual chat turns (not the personality prompt or saved
        # memories) so the extractor doesn't treat its own memory as conversation.
        memory_context = "\n".join(
            f'{m["role"]}: {m["content"]}' for m in st.session_state.messages[-10:]
        )
        memory_extraction_executor.submit(
            extract_and_save_implicit_memory,
            st.session_state.user["uid"],
            user_message,
            memory_context,
        )

    try:
        if uploaded_files:
            with st.chat_message("assistant", avatar="rosen.png"):
                with st.spinner("Росен is reviewing your files..."):
                    text_file_payloads = ""
                    groq_image_parts = []
                    google_document_parts = []

                    for uploaded_file in uploaded_files:
                        file_bytes = uploaded_file.getvalue()
                        if not file_bytes:
                            continue

                        name = uploaded_file.name.lower()
                        mime_type = uploaded_file.type or "application/octet-stream"

                        # Plain-text/code formats are included directly in the prompt.
                        if name.endswith((".txt", ".py", ".csv", ".json", ".md")):
                            try:
                                text_content = file_bytes.decode("utf-8")
                                text_file_payloads += (
                                    f"\n\n--- Contents of {uploaded_file.name} ---\n"
                                    f"{text_content}\n"
                                )
                            except Exception:
                                text_file_payloads += (
                                    f"\n\n--- [Could not decode {uploaded_file.name}] ---\n"
                                )

                        # Screenshots and images go to Groq's vision model.
                        elif mime_type.startswith("image/") or name.endswith(
                            (".png", ".jpg", ".jpeg")
                        ):
                            if not mime_type.startswith("image/"):
                                mime_type = "image/jpeg" if name.endswith((".jpg", ".jpeg")) else "image/png"

                            image_data = base64.b64encode(file_bytes).decode("utf-8")
                            groq_image_parts.append({
                                "type": "image_url",
                                "image_url": {
                                    "url": f"data:{mime_type};base64,{image_data}"
                                }
                            })

                        # Keep PDF/document handling on Google rather than sending
                        # non-image bytes to a vision-only Groq endpoint.
                        else:
                            google_document_parts.append(
                                types.Part.from_bytes(
                                    data=file_bytes,
                                    mime_type=mime_type
                                )
                            )

                    final_prompt = conversation + text_file_payloads
                    analysis_results = []

                    if groq_image_parts:
                        if len(groq_image_parts) > 3:
                            raise ValueError(
                                "Groq vision currently accepts up to 3 images per request. "
                                "Please attach 3 or fewer screenshots at a time."
                            )

                        groq_response = groq_client.chat.completions.create(
                            model=GROQ_VISION_MODEL,
                            messages=[{
                                "role": "user",
                                "content": [
                                    {"type": "text", "text": final_prompt},
                                    *groq_image_parts
                                ]
                            }],
                            temperature=0.2,
                            max_completion_tokens=2048
                        )
                        groq_text = groq_response.choices[0].message.content
                        if groq_text:
                            analysis_results.append(groq_text)

                    if google_document_parts:
                        google_document_parts.append(final_prompt)
                        google_response = client.models.generate_content(
                            model=GOOGLE_DOC_MODEL,
                            contents=google_document_parts
                        )
                        google_text = google_response.text
                        if google_text:
                            analysis_results.append(google_text)

                    assistant_text = "\n\n".join(analysis_results).strip()
                    if not assistant_text:
                        assistant_text = "Росен could not analyze the uploaded files."
                    assistant_text = apply_task_actions(assistant_text)
                    st.markdown(clean_latex_for_streamlit(assistant_text))

            st.session_state.messages.append({
                "role": "assistant",
                "content": assistant_text
            })
            if chat_id and not st.session_state.get("guest_mode"):
                save_message(chat_id, "assistant", assistant_text)

        elif is_image_request(user_message):
            with st.chat_message("assistant", avatar="rosen.png"):
                with st.spinner("Росен is creating your image..."):
                    status_box = st.empty()
                    generated_image = generate_image(user_message, status_box)
                status_box.empty()

                if generated_image is None:
                    st.error("Росен could not generate the image.")
                else:
                    st.image(generated_image, use_container_width=True)
                    st.session_state.messages.append({
                        "role": "assistant",
                        "content": f"Generated image: {user_message}",
                        "type": "image",
                        "image": generated_image,
                    })
                    if chat_id and not st.session_state.get("guest_mode"):
                        save_message(chat_id, "assistant", f"Generated image: {user_message}", image=generated_image)

        else:
            generation_job_id = generation_manager.submit(conversation)
            st.session_state.generation_job_id = generation_job_id
            st.session_state.generation_chat_id = chat_id

    except Exception as error:
        st.error("Росен had trouble generating a response. Your message was still saved.")
        st.exception(error)

render_active_generation()
