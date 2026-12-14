"use client";

import { useCallback, useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import {
  Plus, Printer, Trash2, Pencil, Search, X, ChevronLeft, ChevronRight, ChevronsUpDown, Receipt as ReceiptIcon,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import {
  Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter,
} from "@/components/ui/dialog";
import {
  Sheet, SheetContent, SheetHeader, SheetTitle, SheetDescription, SheetFooter,
} from "@/components/ui/sheet";
import {
  Select, SelectContent, SelectItem, SelectTrigger, SelectValue,
} from "@/components/ui/select";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import {
  Command, CommandEmpty, CommandGroup, CommandInput, CommandItem, CommandList,
} from "@/components/ui/command";
import { DatePicker } from "@/components/ui/date-picker";
import { Textarea } from "@/components/ui/textarea";
import { createClient } from "@/utils/supabase/client";
import { createReceipt, updateReceipt, deleteReceipt } from "@/lib/crud";
import type { Receipt, ReceiptItem, StudentWithProfile, Course, DocumentService, Agent } from "@/lib/types";
import { motion } from "motion/react";

const PER_PAGE = 10;

function receiptDateStr(createdAt: string) {
  const d = new Date(createdAt);
  const day = String(d.getDate()).padStart(2, "0");
  const mon = String(d.getMonth() + 1).padStart(2, "0");
  const yr = d.getFullYear();
  const hh = String(d.getHours()).padStart(2, "0");
  const mm = String(d.getMinutes()).padStart(2, "0");
  return `${day}/${mon}/${yr} ${hh}:${mm}`;
}

// Staff link receipts through free-text notes on the later receipt, e.g.
//   "This receipt settles the remaining amount of R-002/2026"  → R-002/2026 is paid in full
//   "This receipt is replacing from R-008/2026."               → R-008/2026 is void
// Receipt numbers are sometimes typed with spaces ("R - 023/2026"), so they are normalised.
const RECEIPT_NO_PATTERN = String.raw`(R\s*-\s*[^\s,;]+?)\.?(?=\s|,|;|$)`;
const SETTLES_RE = new RegExp(String.raw`settles the remaining amount of\s+` + RECEIPT_NO_PATTERN, "gi");
const REPLACES_RE = new RegExp(String.raw`replacing (?:from\s+)?` + RECEIPT_NO_PATTERN, "gi");

const normNo = (no: string) => no.replace(/\s+/g, "").toLowerCase();

type NoteLinks = { settled: Set<string>; replacedBy: Map<string, string> };

function noteLinks(receipts: Receipt[]): NoteLinks {
  const settled = new Set<string>();
  const replacedBy = new Map<string, string>();
  for (const r of receipts) {
    const note = r.receipt_note ?? "";
    for (const m of note.matchAll(SETTLES_RE)) settled.add(normNo(m[1]));
    for (const m of note.matchAll(REPLACES_RE)) replacedBy.set(normNo(m[1]), r.receipt_no);
  }
  return { settled, replacedBy };
}

// Some receipts record the balance only in the note, e.g.
// "Next payment will be on ... The remaining amount is 11300 THB."
const NOTE_REMAINING_RE = /remaining amount is\s*(?:฿|THB\s*)?([\d,]+(?:\.\d+)?)/i;
const NOTE_NEXT_PAYMENT_RE = /next payment/i;

// A settling receipt's note quotes the *other* receipt's balance
// ("On receipt R-023/2026, the remaining amount is 2410 baht"), so its note text is not its own balance.
const noteDescribesOwnBalance = (note: string) => !/settles the remaining amount of/i.test(note);

function remainingOf(r: Receipt): number {
  if ((r.remaining_amount ?? 0) > 0) return r.remaining_amount;
  const note = r.receipt_note ?? "";
  if (!noteDescribesOwnBalance(note)) return 0;
  const m = note.match(NOTE_REMAINING_RE);
  return m ? Number(m[1].replace(/,/g, "")) || 0 : 0;
}

function hasBalance(r: Receipt) {
  const note = r.receipt_note ?? "";
  return remainingOf(r) > 0 || !!r.next_payment_date || (noteDescribesOwnBalance(note) && NOTE_NEXT_PAYMENT_RE.test(note));
}

const replacedBy = (r: Receipt, links: NoteLinks) => links.replacedBy.get(normNo(r.receipt_no));

function isOutstanding(r: Receipt, links: NoteLinks) {
  const no = normNo(r.receipt_no);
  return hasBalance(r) && !links.settled.has(no) && !links.replacedBy.has(no);
}

function dueLabel(r: Receipt) {
  const amt = remainingOf(r);
  return amt > 0 ? `฿${amt.toLocaleString()} due` : "balance pending";
}

function generateReceiptNo(existing: Receipt[]): string {
  const nums = existing
    .map((r) => r.receipt_no)
    .filter((n) => /^R-\d+$/.test(n))
    .map((n) => parseInt(n.replace("R-", ""), 10))
    .filter((n) => !isNaN(n));
  const next = nums.length > 0 ? Math.max(...nums) + 1 : 1;
  return `R-${String(next).padStart(6, "0")}`;
}

// ─── searchable quick-fill picker ────────────────────────────────────────────

type PickerOption = { id: string; label: string; sublabel?: string; keywords: (string | null | undefined)[] };

function SearchPicker({
  options, value, onPick, placeholder, searchPlaceholder, emptyText,
}: {
  options: PickerOption[];
  value: string | null;
  onPick: (id: string) => void;
  placeholder: string;
  searchPlaceholder: string;
  emptyText: string;
}) {
  const [open, setOpen] = useState(false);
  const picked = options.find((o) => o.id === value);

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger
        className="flex h-9 w-full items-center justify-between gap-2 rounded-lg border border-input bg-transparent px-3 text-sm outline-none focus-visible:ring-2 focus-visible:ring-ring/50"
      >
        {picked
          ? <span className="truncate">{picked.label}</span>
          : <span className="text-muted-foreground">{placeholder}</span>}
        <ChevronsUpDown className="size-4 shrink-0 opacity-50" />
      </PopoverTrigger>
      <PopoverContent align="start" className="w-(--anchor-width) min-w-72 p-0">
        {/* Plain substring match on keywords; cmdk's default fuzzy filter also hits the id */}
        <Command
          filter={(_value, search, keywords) =>
            (keywords ?? []).join(" ").toLowerCase().includes(search.trim().toLowerCase()) ? 1 : 0
          }
        >
          <CommandInput placeholder={searchPlaceholder} />
          <CommandList>
            <CommandEmpty>{emptyText}</CommandEmpty>
            {options.map((o) => (
              <CommandItem
                key={o.id}
                value={o.id}
                keywords={o.keywords.filter((k): k is string => !!k)}
                data-checked={o.id === value}
                onSelect={(id) => {
                  onPick(id);
                  setOpen(false);
                }}
              >
                <div className="flex min-w-0 flex-col">
                  <span className="truncate">{o.label}</span>
                  {o.sublabel && <span className="truncate text-xs text-muted-foreground">{o.sublabel}</span>}
                </div>
              </CommandItem>
            ))}
          </CommandList>
        </Command>
      </PopoverContent>
    </Popover>
  );
}

// ─── linked-receipt picker ───────────────────────────────────────────────────

function ReceiptLinkPicker({
  receipts, value, onChange, studentName, settled,
}: {
  receipts: Receipt[];
  value: string;
  onChange: (id: string) => void;
  studentName: string;
  settled: NoteLinks;
}) {
  const [open, setOpen] = useState(false);
  const picked = receipts.find((r) => r.id === value);

  // Same student first, then receipts still owing money, then everything else
  const name = studentName.trim().toLowerCase();
  const sameStudent = name ? receipts.filter((r) => r.student_name.toLowerCase() === name) : [];
  const rest = receipts.filter((r) => !sameStudent.includes(r));
  const outstanding = rest.filter((r) => isOutstanding(r, settled));
  const others = rest.filter((r) => !isOutstanding(r, settled));

  const renderItem = (r: Receipt) => (
    <CommandItem
      key={r.id}
      value={r.id}
      keywords={[r.receipt_no, r.student_name, r.phone, r.email, r.passport_no].filter((k): k is string => !!k)}
      data-checked={r.id === value}
      onSelect={(id) => { onChange(id); setOpen(false); }}
    >
      <div className="flex min-w-0 flex-1 items-center justify-between gap-3">
        <div className="flex min-w-0 flex-col">
          <span className="truncate">
            <span className="font-mono text-xs">{r.receipt_no}</span> — {r.student_name}
          </span>
          <span className="truncate text-xs text-muted-foreground">
            {receiptDateStr(r.created_at)} · Total ฿{r.total_amount.toLocaleString()}
          </span>
        </div>
        {isOutstanding(r, settled) ? (
          <span className="shrink-0 rounded bg-amber-100 px-1.5 py-0.5 text-[11px] font-medium text-amber-700 dark:bg-amber-500/15 dark:text-amber-400">
            {dueLabel(r)}
          </span>
        ) : replacedBy(r, settled) ? (
          <span className="shrink-0 rounded bg-slate-100 px-1.5 py-0.5 text-[11px] font-medium text-slate-600 dark:bg-slate-500/15 dark:text-slate-400">
            Replaced
          </span>
        ) : hasBalance(r) && (
          <span className="shrink-0 rounded bg-emerald-100 px-1.5 py-0.5 text-[11px] font-medium text-emerald-700 dark:bg-emerald-500/15 dark:text-emerald-400">
            Settled
          </span>
        )}
      </div>
    </CommandItem>
  );

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger
        className="flex h-9 w-full items-center justify-between gap-2 rounded-lg border border-input bg-transparent px-3 text-sm outline-none focus-visible:ring-2 focus-visible:ring-ring/50"
      >
        {picked
          ? <span className="truncate"><span className="font-mono text-xs">{picked.receipt_no}</span> — {picked.student_name}</span>
          : <span className="text-muted-foreground">None (first payment)</span>}
        <ChevronsUpDown className="size-4 shrink-0 opacity-50" />
      </PopoverTrigger>
      <PopoverContent align="start" className="w-(--anchor-width) min-w-80 p-0">
        <Command
          filter={(_value, search, keywords) =>
            (keywords ?? []).join(" ").toLowerCase().includes(search.trim().toLowerCase()) ? 1 : 0
          }
        >
          <CommandInput placeholder="Receipt no, student, phone, email…" />
          <CommandList className="max-h-80">
            <CommandEmpty>No receipt found.</CommandEmpty>
            {picked && (
              <CommandGroup>
                <CommandItem
                  value="__clear__"
                  keywords={["none", "remove", "clear", "unlink"]}
                  onSelect={() => { onChange(""); setOpen(false); }}
                  className="text-red-500"
                >
                  <X className="size-4" /> Remove link
                </CommandItem>
              </CommandGroup>
            )}
            {sameStudent.length > 0 && (
              <CommandGroup heading={`Same student (${sameStudent.length})`}>{sameStudent.map(renderItem)}</CommandGroup>
            )}
            {outstanding.length > 0 && (
              <CommandGroup heading={`Outstanding balance (${outstanding.length})`}>{outstanding.map(renderItem)}</CommandGroup>
            )}
            {others.length > 0 && (
              <CommandGroup heading="Other receipts">{others.map(renderItem)}</CommandGroup>
            )}
          </CommandList>
        </Command>
      </PopoverContent>
    </Popover>
  );
}

// ─── form type ───────────────────────────────────────────────────────────────

type ReceiptForm = {
  receipt_no: string;
  student_name: string;
  phone: string;
  email: string;
  passport_no: string;
  duration: string;
  items: ReceiptItem[];
  paid_amount: number;
  agent_discount: number;
  payment_method: string;
  remaining_amount: number;
  receipt_note: string;
  next_payment_date: string;
  staff_name: string;
  agent_name: string;
  agent_phone: string;
  agent_email: string;
  agent_nationality: string;
  agent_company_register_number: string;
  agent_note: string;
  parent_receipt_id: string;
};

const EMPTY_FORM: ReceiptForm = {
  receipt_no: "",
  student_name: "",
  phone: "",
  email: "",
  passport_no: "",
  duration: "",
  items: [],
  paid_amount: 0,
  agent_discount: 0,
  payment_method: "Cash",
  remaining_amount: 0,
  receipt_note: "",
  next_payment_date: "",
  staff_name: "",
  agent_name: "",
  agent_phone: "",
  agent_email: "",
  agent_nationality: "",
  agent_company_register_number: "",
  agent_note: "",
  parent_receipt_id: "",
};

// ─── panel ───────────────────────────────────────────────────────────────────

interface ReceiptsPanelProps {
  initialReceipts: Receipt[];
  initialStudents: StudentWithProfile[];
  initialCourses: Course[];
  initialServices: DocumentService[];
  initialAgents: Agent[];
}

export function ReceiptsPanel({ initialReceipts, initialStudents, initialCourses, initialServices, initialAgents }: ReceiptsPanelProps) {
  const router = useRouter();
  const [receipts, setReceipts] = useState<Receipt[]>(initialReceipts);
  const [search, setSearch] = useState("");
  const [page, setPage] = useState(1);
  const [formOpen, setFormOpen] = useState(false);
  const [editingReceipt, setEditingReceipt] = useState<Receipt | null>(null);
  const [deletingReceipt, setDeletingReceipt] = useState<Receipt | null>(null);
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [form, setForm] = useState<ReceiptForm>(EMPTY_FORM);
  const [pickedStudentId, setPickedStudentId] = useState<string | null>(null);
  const [pickedAgentId, setPickedAgentId] = useState<string | null>(null);

  const filtered = receipts.filter((r) => {
    if (!r?.receipt_no || !r?.student_name) return false;
    const q = search.toLowerCase();
    return (
      r.receipt_no.toLowerCase().includes(q) ||
      r.student_name.toLowerCase().includes(q) ||
      r.course_name.toLowerCase().includes(q)
    );
  });
  const settled = noteLinks(receipts);
  const totalPages = Math.max(1, Math.ceil(filtered.length / PER_PAGE));
  const paginated = filtered.slice((page - 1) * PER_PAGE, page * PER_PAGE);

  useEffect(() => {
    if (page > totalPages) setPage(totalPages);
  }, [filtered.length, page, totalPages]);

  const refreshReceipts = useCallback(async () => {
    const supabase = createClient();
    const { data } = await supabase.from("receipts").select("*").order("created_at", { ascending: false });
    if (data) setReceipts((data as Receipt[]).filter((r) => r?.receipt_no));
  }, []);

  useEffect(() => {
    const supabase = createClient();
    const ch = supabase
      .channel("receipts-rt")
      .on("postgres_changes", { event: "*", schema: "public", table: "receipts" }, refreshReceipts)
      .subscribe();
    return () => { supabase.removeChannel(ch); };
  }, [refreshReceipts]);

  const totalAmount = form.items.reduce((sum, it) => sum + (it.amount || 0), 0);
  const changeAmount = (form.paid_amount || 0) - totalAmount;

  const openCreate = () => {
    setForm({ ...EMPTY_FORM, receipt_no: generateReceiptNo(receipts) });
    setEditingReceipt(null);
    setSaveError(null);
    setPickedStudentId(null);
    setPickedAgentId(null);
    setFormOpen(true);
  };

  const openEdit = (r: Receipt) => {
    setSaveError(null);
    setPickedStudentId(null);
    setPickedAgentId(null);
    let items: ReceiptItem[] = [];
    if (r.items && r.items.length > 0) {
      items = r.items;
    } else {
      if (r.course_fee > 0) items.push({ name: r.course_name, amount: r.course_fee });
      if (r.visa_fee > 0) items.push({ name: "Visa Fee", amount: r.visa_fee });
    }
    setForm({
      receipt_no: r.receipt_no,
      student_name: r.student_name,
      phone: r.phone ?? "",
      email: r.email ?? "",
      passport_no: r.passport_no ?? "",
      duration: r.duration ?? "",
      items,
      paid_amount: r.paid_amount,
      payment_method: r.payment_method,
      agent_discount: r.agent_discount ?? 0,
      remaining_amount: r.remaining_amount ?? 0,
      receipt_note: r.receipt_note ?? "",
      next_payment_date: r.next_payment_date ?? "",
      staff_name: r.staff_name ?? "",
      agent_name: r.agent_name ?? "",
      agent_phone: r.agent_phone ?? "",
      agent_email: r.agent_email ?? "",
      agent_nationality: r.agent_nationality ?? "",
      agent_company_register_number: r.agent_company_register_number ?? "",
      agent_note: r.agent_note ?? "",
      parent_receipt_id: r.parent_receipt_id ?? "",
    });
    setEditingReceipt(r);
    setFormOpen(true);
  };

  const pickStudent = (id: string | null) => {
    if (!id) return;
    const s = initialStudents.find((s) => s.id === id);
    if (!s) return;
    setPickedStudentId(id);
    setForm((p) => ({
      ...p,
      student_name: s.profiles?.full_name ?? s.name ?? "",
      phone: s.phone ?? "",
      email: s.profiles?.email ?? s.email ?? "",
      passport_no: s.passport_number ?? p.passport_no,
    }));
  };

  const pickAgent = (id: string | null) => {
    if (!id) return;
    const a = initialAgents.find((a) => a.id === id);
    if (!a) return;
    setPickedAgentId(id);
    setForm((p) => ({
      ...p,
      agent_name: a.name ?? "",
      agent_phone: a.phone ?? "",
      agent_email: a.email ?? "",
      agent_nationality: a.nationality ?? "",
    }));
  };

  const linkParent = (id: string) => {
    const parent = receipts.find((r) => r.id === id);
    setForm((p) => ({
      ...p,
      parent_receipt_id: id,
      // Follow-up payment is for the same student — prefill only fields still empty
      ...(parent && {
        student_name: p.student_name || parent.student_name,
        phone: p.phone || (parent.phone ?? ""),
        email: p.email || (parent.email ?? ""),
        passport_no: p.passport_no || (parent.passport_no ?? ""),
        duration: p.duration || (parent.duration ?? ""),
      }),
    }));
  };

  const pickCourse = (id: string | null) => {
    if (!id) return;
    const c = initialCourses.find((c) => c.id === id);
    if (!c) return;
    setForm((p) => ({
      ...p,
      items: [...p.items, { name: c.name, amount: c.price }],
      // Only prefill when empty so a manually typed duration (e.g. "6 months") is kept
      duration: p.duration.trim() || (c.duration_weeks ? `${c.duration_weeks} weeks` : ""),
    }));
  };

  const pickService = (id: string | null) => {
    if (!id) return;
    const s = initialServices.find((s) => s.id === id);
    if (!s) return;
    setForm((p) => ({
      ...p,
      items: [...p.items, { name: s.name, amount: s.price_thb }],
    }));
  };

  const updateItem = (i: number, field: keyof ReceiptItem, value: string | number) => {
    setForm((p) => ({
      ...p,
      items: p.items.map((it, idx) => idx === i ? { ...it, [field]: value } : it),
    }));
  };

  const removeItem = (i: number) => {
    setForm((p) => ({ ...p, items: p.items.filter((_, idx) => idx !== i) }));
  };

  const addItem = () => {
    setForm((p) => ({ ...p, items: [...p.items, { name: "", amount: 0 }] }));
  };

  const handleSave = async () => {
    setSaving(true);
    setSaveError(null);
    const firstItemName = form.items[0]?.name || "—";
    const receiptNo = form.receipt_no.trim() || generateReceiptNo(receipts);
    const payload = {
      receipt_no: receiptNo,
      student_name: form.student_name,
      phone: form.phone || null,
      email: form.email || null,
      passport_no: form.passport_no || null,
      duration: form.duration || null,
      course_name: firstItemName,
      course_fee: 0,
      visa_fee: 0,
      items: form.items,
      total_amount: totalAmount,
      payment_method: form.payment_method,
      paid_amount: form.paid_amount,
      agent_discount: form.agent_discount || 0,
      change_amount: changeAmount,
      remaining_amount: form.remaining_amount || 0,
      receipt_note: form.receipt_note || null,
      next_payment_date: form.next_payment_date || null,
      staff_name: form.staff_name || null,
      agent_name: form.agent_name || null,
      agent_phone: form.agent_phone || null,
      agent_email: form.agent_email || null,
      agent_nationality: form.agent_nationality || null,
      agent_company_register_number: form.agent_company_register_number || null,
      agent_note: form.agent_note || null,
      parent_receipt_id: form.parent_receipt_id || null,
    };

    if (editingReceipt) {
      const res = await updateReceipt(editingReceipt.id, payload);
      if (res.success && res.data) {
        setReceipts((prev) => prev.map((r) => r.id === editingReceipt.id ? (res.data as Receipt) : r));
        setFormOpen(false);
      } else {
        setSaveError(res.error ?? "Update failed");
      }
    } else {
      const res = await createReceipt(payload);
      if (res.success && res.data) {
        setReceipts((prev) => [res.data as Receipt, ...prev]);
        setFormOpen(false);
      } else {
        setSaveError(res.error ?? "Create failed");
      }
    }
    setSaving(false);
  };

  const handleDelete = async () => {
    if (!deletingReceipt) return;
    setSaving(true);
    const res = await deleteReceipt(deletingReceipt.id);
    if (res.success) {
      setReceipts((prev) => prev.filter((r) => r.id !== deletingReceipt.id));
      setDeletingReceipt(null);
    }
    setSaving(false);
  };

  return (
    <main className="px-8 py-10 overflow-auto">
      <motion.div initial={{ opacity: 0, y: 20 }} animate={{ opacity: 1, y: 0 }}>
        <Card className="bg-white dark:bg-slate-800/50 backdrop-blur-md border-slate-200 dark:border-slate-700/50">
          <CardHeader className="flex flex-row items-center justify-between p-8">
            <div className="flex items-center gap-3">
              <div className="p-2 bg-emerald-500/20 rounded-lg">
                <ReceiptIcon size={24} className="text-emerald-500" />
              </div>
              <div>
                <CardTitle className="text-2xl text-slate-900 dark:text-white">Receipts</CardTitle>
                <p className="text-slate-500 dark:text-slate-400 text-sm">Issue and manage payment receipts</p>
              </div>
            </div>
            <div className="flex items-center gap-3">
              <div className="relative">
                <Search size={15} className="absolute left-3 top-1/2 -translate-y-1/2 text-slate-400" />
                <Input
                  placeholder="Search receipts..."
                  value={search}
                  onChange={(e) => { setSearch(e.target.value); setPage(1); }}
                  className="pl-9 w-56"
                />
                {search && (
                  <button onClick={() => setSearch("")} className="absolute right-3 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-600">
                    <X size={14} />
                  </button>
                )}
              </div>
              <Button className="bg-brand-600 hover:bg-brand-700 flex items-center gap-2" onClick={openCreate}>
                <Plus size={16} />
                New Receipt
              </Button>
            </div>
          </CardHeader>

          <CardContent className="px-8 pb-8">
            {paginated.length === 0 ? (
              <p className="text-center text-slate-500 dark:text-slate-400 py-12">
                {search ? "No receipts match your search." : "No receipts yet. Create one above."}
              </p>
            ) : (
              <div className="overflow-x-auto rounded-lg border border-slate-200 dark:border-slate-700/50">
                <table className="w-full text-sm">
                  <thead className="bg-slate-50 dark:bg-slate-800/60">
                    <tr>
                      <th className="text-left px-4 py-3 font-medium text-slate-600 dark:text-slate-300">Receipt No.</th>
                      <th className="text-left px-4 py-3 font-medium text-slate-600 dark:text-slate-300">Date</th>
                      <th className="text-left px-4 py-3 font-medium text-slate-600 dark:text-slate-300">Student</th>
                      <th className="text-left px-4 py-3 font-medium text-slate-600 dark:text-slate-300">Items</th>
                      <th className="text-left px-4 py-3 font-medium text-slate-600 dark:text-slate-300">Total</th>
                      <th className="text-left px-4 py-3 font-medium text-slate-600 dark:text-slate-300">Status</th>
                      <th className="text-left px-4 py-3 font-medium text-slate-600 dark:text-slate-300">Method</th>
                      <th className="text-left px-4 py-3 font-medium text-slate-600 dark:text-slate-300">Actions</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 dark:divide-slate-700/50">
                    {paginated.map((r) => {
                      const parent = r.parent_receipt_id ? receipts.find((p) => p.id === r.parent_receipt_id) : null;
                      // Parent already fully paid → linked receipt is the agent's own payment, not a balance follow-up
                      const isAgentReprint = !!parent && !hasBalance(parent);
                      const followUps = receipts.filter((c) => c.parent_receipt_id === r.id);
                      const hasFollowUp = followUps.some((c) => hasBalance(r));
                      const hasAgentReprint = followUps.length > 0 && !hasBalance(r);
                      return (
                      <tr key={r.id} className="hover:bg-slate-50 dark:hover:bg-slate-800/40 transition-colors">
                        <td className="px-4 py-3 font-mono text-xs text-slate-700 dark:text-slate-200">
                          {r.receipt_no}
                          {parent && (
                            isAgentReprint ? (
                              <div className="mt-0.5 font-sans text-[11px] text-sky-600 dark:text-sky-400">↳ Reprint receipt for agent ({parent.receipt_no})</div>
                            ) : (
                              <div className="mt-0.5 font-sans text-[11px] text-amber-600 dark:text-amber-400">↳ remaining payment of {parent.receipt_no}</div>
                            )
                          )}
                          {hasFollowUp && (
                            <div className="mt-0.5 font-sans text-[11px] text-emerald-600 dark:text-emerald-400">has follow-up payment</div>
                          )}
                          {hasAgentReprint && (
                            <div className="mt-0.5 font-sans text-[11px] text-sky-600 dark:text-sky-400">has agent reprint receipt</div>
                          )}
                        </td>
                        <td className="px-4 py-3 text-slate-600 dark:text-slate-300 text-xs">{receiptDateStr(r.created_at)}</td>
                        <td className="px-4 py-3 font-medium text-slate-900 dark:text-white">{r.student_name}</td>
                        <td className="px-4 py-3 text-slate-600 dark:text-slate-300">
                          {r.items && r.items.length > 0
                            ? r.items.length === 1
                              ? r.items[0].name
                              : `${r.items[0].name} +${r.items.length - 1}`
                            : r.course_name}
                        </td>
                        <td className="px-4 py-3 font-semibold text-slate-900 dark:text-white">฿{r.total_amount.toLocaleString()}</td>
                        <td className="px-4 py-3">
                          {isOutstanding(r, settled) ? (
                            <span className="inline-flex flex-col rounded-md bg-amber-100 px-2 py-0.5 text-xs font-medium text-amber-700 dark:bg-amber-500/15 dark:text-amber-400">
                              Outstanding
                              <span className="text-[11px] font-normal">{dueLabel(r)}</span>
                            </span>
                          ) : replacedBy(r, settled) ? (
                            <span className="inline-flex rounded-md bg-slate-100 px-2 py-0.5 text-xs font-medium text-slate-600 dark:bg-slate-500/15 dark:text-slate-400">
                              Replaced by {replacedBy(r, settled)}
                            </span>
                          ) : (
                            <span className="inline-flex rounded-md bg-emerald-100 px-2 py-0.5 text-xs font-medium text-emerald-700 dark:bg-emerald-500/15 dark:text-emerald-400">
                              {hasBalance(r) ? "Paid in full (settled)" : "Paid in full"}
                            </span>
                          )}
                        </td>
                        <td className="px-4 py-3 text-slate-600 dark:text-slate-300">{r.payment_method}</td>
                        <td className="px-4 py-3">
                          <div className="flex items-center gap-2">
                            <Button variant="ghost" size="sm" className="text-emerald-500 hover:text-emerald-600 h-auto p-0 flex items-center gap-1" onClick={() => router.push(`/admin/receipts/${r.id}/print`)}>
                              <Printer size={13} /> Print
                            </Button>
                            <Button variant="ghost" size="sm" className="text-blue-500 hover:text-blue-600 h-auto p-0 flex items-center gap-1" onClick={() => openEdit(r)}>
                              <Pencil size={13} /> Edit
                            </Button>
                            <Button variant="ghost" size="sm" className="text-red-500 hover:text-red-600 h-auto p-0 flex items-center gap-1" onClick={() => setDeletingReceipt(r)}>
                              <Trash2 size={13} /> Delete
                            </Button>
                          </div>
                        </td>
                      </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}

            {filtered.length > PER_PAGE && (
              <div className="flex items-center justify-between mt-6 pt-4 border-t border-slate-200 dark:border-slate-700">
                <p className="text-sm text-slate-500 dark:text-slate-400">
                  Showing {(page - 1) * PER_PAGE + 1}–{Math.min(page * PER_PAGE, filtered.length)} of {filtered.length}
                </p>
                <div className="flex items-center gap-2">
                  <Button size="sm" className="bg-slate-100 hover:bg-slate-200 dark:bg-slate-700 dark:hover:bg-slate-600 text-slate-700 dark:text-slate-300 disabled:opacity-30 flex items-center gap-1" disabled={page === 1} onClick={() => setPage((p) => p - 1)}>
                    <ChevronLeft size={16} /> Prev
                  </Button>
                  <span className="text-sm text-slate-500 px-2">{page} / {totalPages}</span>
                  <Button size="sm" className="bg-slate-100 hover:bg-slate-200 dark:bg-slate-700 dark:hover:bg-slate-600 text-slate-700 dark:text-slate-300 disabled:opacity-30 flex items-center gap-1" disabled={page === totalPages} onClick={() => setPage((p) => p + 1)}>
                    Next <ChevronRight size={16} />
                  </Button>
                </div>
              </div>
            )}
          </CardContent>
        </Card>
      </motion.div>

      {/* ── Create / Edit Sheet ── */}
      <Sheet open={formOpen} onOpenChange={(o) => { if (!o) { setFormOpen(false); setEditingReceipt(null); } }}>
        <SheetContent side="right" className="sm:max-w-lg flex flex-col">
          <SheetHeader className="px-6 pt-6 pb-4 border-b border-border">
            <SheetTitle>{editingReceipt ? "Edit Receipt" : "New Receipt"}</SheetTitle>
            <SheetDescription>{editingReceipt ? `Editing ${editingReceipt.receipt_no}` : "Fill in the details below."}</SheetDescription>
          </SheetHeader>

          <div className="flex-1 overflow-y-auto px-6 py-5 space-y-4">
            {/* Student quick-fill */}
            {initialStudents.length > 0 && (
              <div className="space-y-1.5">
                <label className="text-sm font-medium">Quick-fill from Student</label>
                <SearchPicker
                  value={pickedStudentId}
                  onPick={pickStudent}
                  placeholder="Search student…"
                  searchPlaceholder="Name, email, phone or passport…"
                  emptyText="No student found."
                  options={initialStudents.map((s) => {
                    const name = s.profiles?.full_name ?? s.name ?? s.id;
                    const email = s.profiles?.email ?? s.email;
                    return {
                      id: s.id,
                      label: name,
                      sublabel: [email, s.phone].filter(Boolean).join(" · "),
                      keywords: [name, email, s.phone, s.passport_number],
                    };
                  })}
                />
              </div>
            )}

            <div className="space-y-1.5">
              <label className="text-sm font-medium">Receipt No</label>
              <Input
                placeholder="R-000001"
                value={form.receipt_no}
                onChange={(e) => setForm((p) => ({ ...p, receipt_no: e.target.value }))}
                className="font-mono"
              />
            </div>

            <div className="space-y-1.5">
              <label className="text-sm font-medium">Linked to Previous Receipt <span className="text-slate-400 text-xs">(optional — for 2nd/3rd payment)</span></label>
              <ReceiptLinkPicker
                // Exclude self and direct follow-ups so a receipt can't link into a loop
                receipts={receipts.filter((r) =>
                  r.id !== editingReceipt?.id && (!editingReceipt || r.parent_receipt_id !== editingReceipt.id)
                )}
                value={form.parent_receipt_id}
                studentName={form.student_name}
                settled={settled}
                onChange={linkParent}
              />
            </div>

            <div className="space-y-1.5">
              <label className="text-sm font-medium">Student Name *</label>
              <Input
                placeholder="Full name"
                value={form.student_name}
                onChange={(e) => setForm((p) => ({ ...p, student_name: e.target.value }))}
              />
            </div>

            <div className="grid grid-cols-2 gap-3">
              <div className="space-y-1.5">
                <label className="text-sm font-medium">Phone</label>
                <Input
                  placeholder="09X-XXX-XXXX"
                  value={form.phone}
                  onChange={(e) => setForm((p) => ({ ...p, phone: e.target.value }))}
                />
              </div>
              <div className="space-y-1.5">
                <label className="text-sm font-medium">Email</label>
                <Input
                  placeholder="student@email.com"
                  value={form.email}
                  onChange={(e) => setForm((p) => ({ ...p, email: e.target.value }))}
                />
              </div>
            </div>

            <div className="grid grid-cols-2 gap-3">
              <div className="space-y-1.5">
                <label className="text-sm font-medium">Passport No <span className="text-slate-400 text-xs">(not on receipt)</span></label>
                <Input
                  placeholder="A1234567"
                  value={form.passport_no}
                  onChange={(e) => setForm((p) => ({ ...p, passport_no: e.target.value }))}
                />
              </div>
              <div className="space-y-1.5">
                <label className="text-sm font-medium">Duration <span className="text-slate-400 text-xs">(not on receipt)</span></label>
                <Input
                  placeholder="e.g. 6 months"
                  value={form.duration}
                  onChange={(e) => setForm((p) => ({ ...p, duration: e.target.value }))}
                />
              </div>
            </div>

            {/* Items */}
            <div className="space-y-2">
              <div className="flex items-center justify-between">
                <label className="text-sm font-medium">Items *</label>
                <button
                  type="button"
                  onClick={addItem}
                  className="text-xs text-emerald-600 hover:text-emerald-700 flex items-center gap-1"
                >
                  <Plus size={12} /> Add item
                </button>
              </div>

              {/* Quick-add from course */}
              {initialCourses.length > 0 && (
                <Select onValueChange={pickCourse}>
                  <SelectTrigger className="text-xs h-8"><SelectValue placeholder="+ Add from Course…" /></SelectTrigger>
                  <SelectContent>
                    {initialCourses.map((c) => (
                      <SelectItem key={c.id} value={c.id}>
                        {c.name} — ฿{c.price.toLocaleString()}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              )}

              {/* Quick-add from service */}
              {initialServices.length > 0 && (
                <Select onValueChange={pickService}>
                  <SelectTrigger className="text-xs h-8"><SelectValue placeholder="+ Add from Service…" /></SelectTrigger>
                  <SelectContent>
                    {initialServices.map((s) => (
                      <SelectItem key={s.id} value={s.id}>
                        {s.name} — ฿{s.price_thb.toLocaleString()}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              )}

              {form.items.length === 0 && (
                <p className="text-xs text-slate-400 py-1">No items yet. Use quick-add or click &quot;Add item&quot;.</p>
              )}

              {form.items.map((item, i) => (
                <div key={i} className="flex gap-2 items-center">
                  <Input
                    placeholder="Item name"
                    value={item.name}
                    onChange={(e) => updateItem(i, "name", e.target.value)}
                    className="flex-1 h-8 text-sm"
                  />
                  <Input
                    type="number"
                    placeholder="0"
                    value={item.amount || ""}
                    onChange={(e) => updateItem(i, "amount", Number(e.target.value))}
                    className="w-28 h-8 text-sm"
                  />
                  <button
                    type="button"
                    onClick={() => removeItem(i)}
                    className="text-slate-400 hover:text-red-500 flex-shrink-0"
                  >
                    <X size={14} />
                  </button>
                </div>
              ))}
            </div>

            <div className="flex justify-between text-sm font-semibold text-slate-900 dark:text-white border-t border-slate-200 dark:border-slate-700 pt-2">
              <span>Total</span>
              <span>฿{totalAmount.toLocaleString()}</span>
            </div>

            <div className="grid grid-cols-2 gap-3">
              <div className="space-y-1.5">
                <label className="text-sm font-medium">Paid Amount (฿)</label>
                <Input
                  type="number"
                  value={form.paid_amount || ""}
                  onChange={(e) => setForm((p) => ({ ...p, paid_amount: Number(e.target.value) }))}
                />
              </div>
              <div className="space-y-1.5">
                <label className="text-sm font-medium">Payment Method</label>
                <Select value={form.payment_method} onValueChange={(v) => { if (v) setForm((p) => ({ ...p, payment_method: v })); }}>
                  <SelectTrigger><SelectValue /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="Cash">Cash</SelectItem>
                    <SelectItem value="Bank Transfer">Bank Transfer</SelectItem>
                    <SelectItem value="Other">Other</SelectItem>
                  </SelectContent>
                </Select>
              </div>
            </div>

            <div className="space-y-1.5">
              <label className="text-sm font-medium">Agent Discount (฿)</label>
              <Input
                type="number"
                placeholder="0"
                value={form.agent_discount || ""}
                onChange={(e) => setForm((p) => ({ ...p, agent_discount: Number(e.target.value) }))}
              />
            </div>

            <div className="flex justify-between text-sm text-slate-500 dark:text-slate-400">
              <span>Change</span>
              <span className={changeAmount < 0 ? "text-red-500" : ""}>฿{changeAmount.toLocaleString()}</span>
            </div>

            <div className="grid grid-cols-2 gap-3">
              <div className="space-y-1.5">
                <label className="text-sm font-medium">Remaining Amount (฿)</label>
                <Input
                  type="number"
                  placeholder="0"
                  value={form.remaining_amount || ""}
                  onChange={(e) => setForm((p) => ({ ...p, remaining_amount: Number(e.target.value) }))}
                />
              </div>
              <div className="space-y-1.5">
                <label className="text-sm font-medium">Next Payment Date</label>
                <DatePicker
                  value={form.next_payment_date}
                  onChange={(v) => setForm((p) => ({ ...p, next_payment_date: v }))}
                  placeholder="Pick a date"
                />
              </div>
            </div>

            <div className="space-y-1.5">
              <label className="text-sm font-medium">Note</label>
              <Textarea
                placeholder="Additional note"
                value={form.receipt_note}
                onChange={(e) => setForm((p) => ({ ...p, receipt_note: e.target.value }))}
              />
            </div>

            <div className="space-y-1.5">
              <label className="text-sm font-medium">Staff Name</label>
              <Input
                placeholder="Admin"
                value={form.staff_name}
                onChange={(e) => setForm((p) => ({ ...p, staff_name: e.target.value }))}
              />
            </div>

            <div className="space-y-3 border-t border-slate-200 dark:border-slate-700 pt-3">
              <label className="text-sm font-semibold">Agent Information</label>

              {initialAgents.length > 0 && (
                <div className="space-y-1.5">
                  <label className="text-sm font-medium">Quick-fill from Agent</label>
                  <SearchPicker
                    value={pickedAgentId}
                    onPick={pickAgent}
                    placeholder="Search agent…"
                    searchPlaceholder="Name, company, email or phone…"
                    emptyText="No agent found."
                    options={initialAgents.map((a) => ({
                      id: a.id,
                      label: a.name,
                      sublabel: [a.company_name, a.email, a.phone].filter(Boolean).join(" · "),
                      keywords: [a.name, a.company_name, a.email, a.phone, a.id_passport_number],
                    }))}
                  />
                </div>
              )}

              <div className="space-y-1.5">
                <label className="text-sm font-medium">Agent Name</label>
                <Input
                  placeholder="Full name"
                  value={form.agent_name}
                  onChange={(e) => setForm((p) => ({ ...p, agent_name: e.target.value }))}
                />
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div className="space-y-1.5">
                  <label className="text-sm font-medium">Agent Phone</label>
                  <Input
                    placeholder="09X-XXX-XXXX"
                    value={form.agent_phone}
                    onChange={(e) => setForm((p) => ({ ...p, agent_phone: e.target.value }))}
                  />
                </div>
                <div className="space-y-1.5">
                  <label className="text-sm font-medium">Agent Email</label>
                  <Input
                    placeholder="agent@email.com"
                    value={form.agent_email}
                    onChange={(e) => setForm((p) => ({ ...p, agent_email: e.target.value }))}
                  />
                </div>
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div className="space-y-1.5">
                  <label className="text-sm font-medium">Agent Nationality</label>
                  <Input
                    placeholder="e.g. Thai"
                    value={form.agent_nationality}
                    onChange={(e) => setForm((p) => ({ ...p, agent_nationality: e.target.value }))}
                  />
                </div>
                <div className="space-y-1.5">
                  <label className="text-sm font-medium">Company Register No.</label>
                  <Input
                    placeholder="e.g. 0105561000000"
                    value={form.agent_company_register_number}
                    onChange={(e) => setForm((p) => ({ ...p, agent_company_register_number: e.target.value }))}
                  />
                </div>
              </div>

              <div className="space-y-1.5">
                <label className="text-sm font-medium">Agent Note</label>
                <Textarea
                  placeholder="Additional note"
                  value={form.agent_note}
                  onChange={(e) => setForm((p) => ({ ...p, agent_note: e.target.value }))}
                />
              </div>
            </div>
          </div>

          <SheetFooter className="px-6 py-4 border-t border-border space-y-2">
            {saveError && <p className="text-sm text-red-500 text-center">{saveError}</p>}
            <Button
              onClick={handleSave}
              disabled={saving || !form.student_name || form.items.length === 0}
              className="w-full bg-brand-600 hover:bg-brand-700"
              size="lg"
            >
              {saving ? "Saving…" : editingReceipt ? "Save Changes" : "Create Receipt"}
            </Button>
          </SheetFooter>
        </SheetContent>
      </Sheet>

      {/* ── Delete Confirm ── */}
      <Dialog open={!!deletingReceipt} onOpenChange={(o) => !o && setDeletingReceipt(null)}>
        <DialogContent className="max-w-sm">
          <DialogHeader><DialogTitle>Delete Receipt</DialogTitle></DialogHeader>
          <p className="text-sm text-muted-foreground">
            Delete <span className="font-semibold text-foreground">{deletingReceipt?.receipt_no}</span>? This cannot be undone.
          </p>
          <DialogFooter showCloseButton>
            <Button variant="destructive" onClick={handleDelete} disabled={saving}>
              {saving ? "Deleting…" : "Delete"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

    </main>
  );
}
