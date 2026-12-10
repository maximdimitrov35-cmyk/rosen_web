import { p } from "../types";
void p;

/** 5.0w Hash Pass page ("💰 Finances & Notes"). */
const vault = {
  title: "💰 Finances & Notes",
  networkError: "Network problem. Check your connection and try again.",
  tooBusy: "Rosen's server was too busy to check that. Try again in a moment — it didn't count as a wrong try.",
  // Hash Pass rules (same wording as the Worker)
  minLength: p({ one: "Your Hash Pass must be at least {n} characters.", other: "Your Hash Pass must be at least {n} characters." }),
  tooLong: "That Hash Pass is too long.",
  needLetter: "Your Hash Pass must include at least one letter.",
  needNumber: "Your Hash Pass must include at least one number.",
  noMatch: "The two Hash Passes don't match.",
  idleLocked: "Hash Pass locked after 15 minutes of inactivity.",
  lockedAgain: "Hash Pass locked. Enter it again.",
  isSet: "Your Hash Pass is set.",
  newIsSet: "Your new Hash Pass is set.",
  enterPass: "Enter your Hash Pass.",
  enterCode: "Enter the 6-digit code from your email.",
  // subtitles
  subFinances: "💰 Finances · unlocked",
  subNotes: "🗒️ Notes · unlocked",
  unlocked: "Unlocked",
  createTitle: "Create your Hash Pass",
  resetTitle: "Reset your Hash Pass",
  locked: "Locked",
  // create
  createHint: p({
    one: "Finances & Notes are protected by a Hash Pass, a separate passcode just for this page. It needs at least {n} characters, with a letter and a number, and should be different from your login password.",
    other: "Finances & Notes are protected by a Hash Pass, a separate passcode just for this page. It needs at least {n} characters, with a letter and a number, and should be different from your login password.",
  }),
  passPh: "Hash Pass",
  confirmPh: "Confirm Hash Pass",
  create: "Create Hash Pass",
  // enter
  enterTitle: "Enter your Hash Pass to open Finances & Notes",
  tooMany: p({
    one: "Too many wrong tries. Try again in {n} minute(s), or reset your Hash Pass.",
    other: "Too many wrong tries. Try again in {n} minute(s), or reset your Hash Pass.",
  }),
  checking: "Checking…",
  unlock: "Unlock",
  forgot: "Forgot Hash Pass? Reset it with an email code",
  // reset
  noEmail: "Your account has no email address, so a recovery code can't be sent.",
  willEmail: "We'll email a 6-digit code to",
  willEmailEnd: ".",
  sending: "Sending…",
  sendCode: "Send recovery code",
  codePh: "6-digit code from your email",
  newPassPh: "New Hash Pass",
  confirmNewPh: "Confirm new Hash Pass",
  setNew: "Set new Hash Pass",
  resend: "Resend code",
  // menu
  whereTo: "Unlocked — where to?",
  tileFinances: "Finances",
  tileNotes: "Notes",
  tileLock: "Lock",
  relockHint: "Locks again when you leave this page or after 15 minutes idle.",
  // messages from the server (shown translated when they match exactly)
  errAlready: "You already have a Hash Pass. Enter it, or reset it with an email code.",
  errNotSet: "You haven't set a Hash Pass yet.",
  errLockedFor: p({
    one: "Too many wrong tries. Hash Pass is locked for {n} more minute(s).",
    other: "Too many wrong tries. Hash Pass is locked for {n} more minute(s).",
  }),
  errLocked15: "Too many wrong tries. Hash Pass is locked for 15 minutes.",
  errDamaged: "Your Hash Pass record looks damaged. Reset it with an email code.",
  errChanged: "Your Hash Pass just changed. Please try again.",
  errWrong: p({ one: "Wrong Hash Pass. {n} attempt left.", other: "Wrong Hash Pass. {n} attempts left." }),
  errWait: "Please wait a moment and try again.",
  codeSent: "We sent a 6-digit code to {email}.",
  codeWait: p({ one: "Please wait {n} seconds before requesting another code.", other: "Please wait {n} seconds before requesting another code." }),
  codeTooManySent: "Too many codes requested. Please wait 15 minutes and try again.",
  codeInvalid: "This code is no longer valid. Please request a new one.",
  codeExpired: "This code has expired. Please request a new one.",
  codeTooManyTries: "Too many incorrect attempts. Please request a new code.",
  codeWrong: p({ one: "Incorrect code. {n} attempt left.", other: "Incorrect code. {n} attempts left." }),
} as const;

export default vault;
