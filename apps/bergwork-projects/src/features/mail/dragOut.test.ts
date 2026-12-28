import { it, expect, vi } from "vitest";
import { seed } from "../../domain/seed";
const files = { preview: {tempFile:vi.fn(async(name:string,_bytes:Uint8Array)=>`C:\\temp\\${name}`)}, dragOut: vi.fn(async()=>"copy") };
vi.mock("../../platform",()=>({platform:{kind:"tauri",info:{platform:"win32"},files}}));
vi.mock("../../platform/filesync",()=>({localPathOf:()=>null}));
vi.mock("../../ui/dnd",()=>({beginNative:vi.fn(),endNative:vi.fn(),resumeNative:vi.fn()}));
const { exportMailPaths } = await import("./dragOut");
it("echte MIME-Bytes über die vorhandene tempFile-Bridge, gleiche Betreffe bekommen verschiedene Namen",async()=>{
 const s=seed(); const box=s.mailboxes.find(b=>b.kind==="personal" && b.ownerId===s.me)!;
 const base=s.mails.find(m=>m.mailboxId===box.id)!;
 const mails=[{...base,id:"one",subject:"Plan",graph:{id:"g-one"}},{...base,id:"two",subject:"Plan",graph:{id:"g-two"}}];
 const bytes=Uint8Array.from([77,73,77,69,13,10,228,0,255]);
 const request=vi.fn(async()=>({status:200,body:btoa(String.fromCharCode(...bytes)),headers:{}}));
 const transport={request:async<T,>()=>{const r=await request();return {...r,body:r.body as T};}};
 const paths=await exportMailPaths(s,mails,transport,files.preview.tempFile,()=>false);
 expect(paths).toEqual(["C:\\temp\\Plan.eml","C:\\temp\\Plan (2).eml"]);
 expect(files.preview.tempFile.mock.calls[0]![1]).toEqual(bytes);
 expect(request.mock.calls.length).toBe(2);
});
it("unlesbare Quelle und Abbruch liefern keine vermeintliche Originaldatei",async()=>{
 const s=seed();const m=s.mails.find(m=>!m.shared)!;
 const temp=vi.fn(async()=>"x");const request=async<T,>()=>({status:403,body:"" as T,headers:{}});
 await expect(exportMailPaths(s,[m],{request},temp,()=>false)).rejects.toThrow();
 expect(temp).not.toHaveBeenCalled();
 await expect(exportMailPaths(s,[m],{request},temp,()=>true)).rejects.toThrow("canceled");
});
