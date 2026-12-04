"use client";
import { useEffect,useState } from "react";
type Holiday={id:string;date:string;name:string};
export default function HolidayManager(){const [items,setItems]=useState<Holiday[]>([]);const [date,setDate]=useState("");const [name,setName]=useState("");const [error,setError]=useState("");const [busy,setBusy]=useState(false);
 async function fetchHolidays(): Promise<Holiday[]> {
  const r = await fetch("/api/company/holidays");
  const j = await r.json();
  if (!r.ok) throw new Error(j.error ?? "Could not load holidays");
  return j.data;
 }
 async function load() {
  setItems(await fetchHolidays());
 }
 useEffect(() => {
  let active = true;
  fetchHolidays()
   .then((data) => { if (active) setItems(data); })
   .catch((e) => { if (active) setError(e instanceof Error ? e.message : "Could not load holidays"); });
  return () => { active = false; };
 }, []);
 async function add(e:React.FormEvent){e.preventDefault();setBusy(true);setError("");try{const r=await fetch("/api/company/holidays",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({date,name})});const j=await r.json();if(!r.ok)throw new Error(j.error??"Could not add holiday");setName("");setDate("");await load()}catch(e){setError(e instanceof Error?e.message:"Could not add holiday")}finally{setBusy(false)}}
 async function remove(id:string){setBusy(true);setError("");try{const r=await fetch("/api/company/holidays",{method:"DELETE",headers:{"content-type":"application/json"},body:JSON.stringify({id})});const j=await r.json();if(!r.ok)throw new Error(j.error??"Could not remove holiday");await load()}catch(e){setError(e instanceof Error?e.message:"Could not remove holiday")}finally{setBusy(false)}}
 return <section className="mt-6 rounded-xl border bg-white p-5"><div><h2 className="font-semibold">Company holidays</h2><p className="mt-1 text-sm text-slate-500">Holiday dates are excluded from working-day leave calculations. Calendar-day policies still count calendar dates.</p></div>{error&&<p role="alert" className="mt-3 text-sm text-red-700">{error}</p>}<form onSubmit={add} className="mt-4 grid gap-3 sm:grid-cols-[1fr_2fr_auto]"><label className="block text-sm font-medium">Date<input required type="date" value={date} onChange={e=>setDate(e.target.value)} className="mt-1 w-full rounded-lg border px-3 py-2 font-normal"/></label><label className="block text-sm font-medium">Holiday name<input required minLength={2} maxLength={120} value={name} onChange={e=>setName(e.target.value)} className="mt-1 w-full rounded-lg border px-3 py-2 font-normal"/></label><button disabled={busy} className="self-end rounded-lg bg-indigo-600 px-4 py-2 text-sm font-medium text-white disabled:opacity-50">Add holiday</button></form><div className="mt-4 divide-y">{items.map(h=><div key={h.id} className="flex items-center justify-between gap-3 py-3 text-sm"><span><strong className="font-medium">{new Date(h.date).toLocaleDateString()}</strong><span className="ml-3 text-slate-600">{h.name}</span></span><button disabled={busy} onClick={()=>remove(h.id)} className="text-red-700 disabled:opacity-50">Remove</button></div>)}{!items.length&&<p className="py-4 text-sm text-slate-500">No holidays configured.</p>}</div></section>
}
