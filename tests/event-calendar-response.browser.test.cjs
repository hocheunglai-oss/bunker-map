/* Actual calendar, navigation, guard, compiled CSS and HTTP API/store CAS. Only auth/DB/provider transports are synthetic. */
const assert=require("node:assert/strict"),http=require("node:http")
const {mkdtempSync,mkdirSync,readFileSync,writeFileSync}=require("node:fs"),{join,resolve,basename,isAbsolute}=require("node:path"),{tmpdir}=require("node:os")
const {build}=require("esbuild"),postcss=require("postcss"),tailwind=require("@tailwindcss/postcss")
const xlsx=require("xlsx")
const {chromium,webkit}=require(process.env.PLAYWRIGHT_MODULE||"playwright")
const root=resolve(__dirname,".."),output=process.env.EVENT_CALENDAR_RESPONSE_SCREENSHOTS||mkdtempSync(join(tmpdir(),"fcuno-calendar-response-"))
assert.ok(isAbsolute(output));mkdirSync(output,{recursive:true})
const wait=ms=>new Promise(resolve=>setTimeout(resolve,ms))
async function until(predicate,label){for(let n=0;n<200;n++){if(predicate())return;await wait(10)}assert.fail(label)}
async function main(){
  const fixture=`import React from"react";import{createRoot}from"react-dom/client";import Page from"./app/admin/eventcalendar/page";import{AdminNavigationShell}from"./components/AdminNavigationShell";import{AdminRouteGuard}from"./components/AdminRouteGuard";import{ADMIN_PAGE_DEFINITIONS,normaliseAdminPagePermissions}from"./lib/adminPages";import{writeClientStorage}from"./lib/clientStorage";
const permission=new URL(location.href).searchParams.get("permission")||"edit";window.__calendarAuth={loading:false,authenticated:permission!=="signedout",resetRequired:false,username:"SYNTHETIC USER",displayName:"Synthetic User",role:"STAFF",permissions:normaliseAdminPagePermissions({"event-calendar":permission==="signedout"?"none":permission}),pages:ADMIN_PAGE_DEFINITIONS};localStorage.setItem("bunker-map-office-calendar-people",JSON.stringify(["STALE CACHE"]));localStorage.setItem("bunker-map-office-calendar-email-recipients","stale@example.test");const app=createRoot(document.getElementById("root"));function render(){writeClientStorage("bunker_admin_actor",JSON.stringify(window.__calendarAuth));app.render(<div className="fc-admin-scope"><AdminNavigationShell><AdminRouteGuard><Page key={window.__calendarAuth.username}/></AdminRouteGuard></AdminNavigationShell></div>)}window.__replaceCalendarAccount=()=>{window.__calendarAuth={...window.__calendarAuth,username:"SECOND SYNTHETIC USER"};render()};render();`
  const mocks={"next/navigation":"const router={push:()=>{},replace:()=>{},prefetch:()=>{}};export const useRouter=()=>router;export const usePathname=()=>location.pathname;","next/link":"import React from'react';export default function Link({prefetch,...props}){return <a {...props}/>;}","next/image":"import React from'react';export default function Image({priority,unoptimized,fill,...props}){return <img {...props}/>;}"}
  const bundle=await build({absWorkingDir:root,stdin:{contents:fixture,resolveDir:root,sourcefile:"calendar-response-fixture.tsx",loader:"tsx"},bundle:true,write:false,outdir:"fixture",platform:"browser",format:"iife",jsx:"automatic",logLevel:"warning",define:{"process.env.NODE_ENV":'"development"'},plugins:[{name:"synthetic-auth",setup(b){b.onResolve({filter:/^(?:@\/lib\/useSimpleAdminAuth|next\/(navigation|link|image))$/},args=>({path:args.path,namespace:"fixture"}));b.onLoad({filter:/.*/,namespace:"fixture"},args=>({resolveDir:root,loader:"tsx",contents:args.path.endsWith("useSimpleAdminAuth")?'export const useSimpleAdminAuth=()=>window.__calendarAuth;export const clearAdminClientSessionCache=()=>{};':mocks[args.path]}))}}]})
  const assets=new Map(bundle.outputFiles.map(file=>[`/${basename(file.path)}`,file.contents])),js=[...assets.keys()].find(name=>name.endsWith(".js"))
  const css=(await postcss([tailwind()]).process(readFileSync(join(root,"app/globals.css"),"utf8"),{from:join(root,"app/globals.css")})).css
  const html=`<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><link rel="stylesheet" href="/globals.css"></head><body><div id="root"></div><script src="${js}"></script></body></html>`
  let row,requests,writes,access,mode,holdSave,releaseSave,heldReads,reads,sideEffects
  const today=new Intl.DateTimeFormat("en-CA",{timeZone:"Asia/Hong_Kong",year:"numeric",month:"2-digit",day:"2-digit"}).format(new Date())
  const initial=()=>({events:[{id:"synthetic",title:"SYNTHETIC VERIFIED EVENT",startDate:today,endDate:today,people:["OL"],tags:[]}],people:["OL","CY"],emailRecipientsText:"office@example.test",deletedEventIds:[]})
  function reset(payload=initial()){row={payload:structuredClone(payload),updated_at:"2026-10-16T00:00:00.000Z"};requests=[];writes=0;reads=0;access="edit";mode="normal";holdSave=false;releaseSave=null;heldReads=[];sideEffects=[]}
  reset()
  const client={from(table){assert.equal(table,"office_calendar_store");let values,expected;const q={select(){return q},eq(field,value){if(field==="updated_at")expected=value;return q},update(value){values=value;return q},async maybeSingle(){if(!values){reads++;return{data:structuredClone(row),error:null}}if(expected!==row.updated_at)return{data:null,error:null};row=structuredClone(values);writes++;return{data:{payload:structuredClone(row.payload)},error:null}}};return q}}
  const modules={"next/server":{NextResponse:{json:Response.json}},"@supabase/supabase-js":{createClient:()=>client},"@/lib/adminAuth":{getAdminSession:async()=>({authenticated:access!=="signedout"}),hasAdminPagePermission:(_s,_p,required)=>["edit","view"].includes(access)&&(required==="view"||access==="edit")},"@/lib/adminAudit":{createAdminAuditContext:()=>({}),createAdminAuditedSupabaseClient:()=>client},"@/lib/calendarStaff":{loadCalendarStaffDirectory:async()=>[],resolveCalendarStaffRecipients:()=>({recipients:[]})}}
  const serverBundle=await build({absWorkingDir:root,entryPoints:["app/api/office-calendar-store/[key]/route.ts"],bundle:true,write:false,platform:"node",format:"cjs",target:"node24",logLevel:"warning",plugins:[{name:"synthetic-service",setup(b){b.onResolve({filter:/^(?:next\/server|@supabase\/supabase-js|@\/lib\/(adminAuth|adminAudit|calendarStaff))$/},args=>({path:args.path,external:true}))}}]})
  const loaded={exports:{}};new Function("require","module","exports","process",serverBundle.outputFiles[0].text)(name=>modules[name]??require(name),loaded,loaded.exports,{env:{NEXT_PUBLIC_SUPABASE_URL:"https://synthetic.invalid",SUPABASE_SERVICE_ROLE_KEY:"synthetic-only"}})
  const json=(res,data,status=200)=>res.writeHead(status,{"content-type":"application/json","cache-control":"private, no-store"}).end(JSON.stringify(data))
  const server=http.createServer(async(req,res)=>{try{const url=new URL(req.url,"http://localhost")
    if(url.pathname==="/api/office-calendar-store/event-calendar"){
      const chunks=[];for await(const chunk of req)chunks.push(chunk);const body=chunks.length?Buffer.concat(chunks).toString():undefined;requests.push({method:req.method,body:body?JSON.parse(body):null})
      if(req.method==="GET"&&mode==="malformed-read")return json(res,{payload:{events:"BROKEN",people:"BROKEN",emailRecipientsText:{}},protocolVersion:2,eventVersions:{},settingVersions:{},storeVersion:"a".repeat(64)})
      const result=await loaded.exports[req.method](new Request(`https://synthetic.invalid${url.pathname}`,{method:req.method,...(body?{body,headers:{"content-type":"application/json"}}:{})}),{params:Promise.resolve({key:"event-calendar"})})
      const data=await result.json()
      if(req.method==="GET"&&mode==="hold-read")await new Promise(resolve=>heldReads.push({resolve,data}))
      if(req.method==="PATCH"&&holdSave)await new Promise(resolve=>{releaseSave=resolve})
      if(req.method==="PATCH"&&result.ok&&mode==="bad-ack")data.settingVersions.people="a".repeat(64)
      return json(res,data,result.status)
    }
    if(url.pathname==="/api/event-calendar/public-holidays")return req.method==="POST"?json(res,{complete:true,coverage:[],storeVersion:"a".repeat(64),revision:"b".repeat(64),plan:{additions:[{id:"synthetic-holiday",title:"SYNTHETIC HOLIDAY FOR PREVIEW ONLY",startDate:today,endDate:today}],updates:[],removals:[],preserved:[]}}):json(res,{events:[],complete:true,coverage:[]})
    if(url.pathname==="/api/event-calendar/google-events")return json(res,{events:[]})
    if(["/api/event-calendar/google-sync","/api/event-calendar/email-notify"].includes(url.pathname)){const chunks=[];for await(const chunk of req)chunks.push(chunk);sideEffects.push(url.pathname);requests.push({path:url.pathname,method:req.method,body:chunks.length?JSON.parse(Buffer.concat(chunks).toString()):null});return json(res,{success:true,status:"delivered",sent:1,queued:0,updated:0,inserted:0,deleted:0})}
    if(url.pathname==="/api/parser-reports")return json(res,{readyForUserReview:0})
    if(url.pathname==="/fc-uno-sidebar-logo.png")return res.writeHead(200,{"content-type":"image/png"}).end(readFileSync(join(root,"public/fc-uno-sidebar-logo.png")))
    if(url.pathname==="/globals.css")return res.writeHead(200,{"content-type":"text/css"}).end(css)
    const asset=assets.get(url.pathname);return res.writeHead(200,{"content-type":asset?"text/javascript":"text/html"}).end(asset||html)
  }catch(error){json(res,{message:error.message},500)}})
  await new Promise(resolve=>server.listen(0,"127.0.0.1",resolve));const origin=`http://127.0.0.1:${server.address().port}`,results=[]
  const viewports=[[320,568],[320,844],[320,1000],[390,568],[390,844],[390,1000],[1440,1000]]
  try{for(const[engineName,engine]of[["chromium",chromium],["webkit",webkit]]){const browser=await engine.launch({headless:true,...(engineName==="chromium"&&process.env.CHROME_EXECUTABLE_PATH?{executablePath:process.env.CHROME_EXECUTABLE_PATH}:{})});try{for(const[width,height]of viewports)for(const scheme of["light","dark"])for(const permission of["edit","view","none","signedout"]){
    reset();access=permission;const context=await browser.newContext({viewport:{width,height},colorScheme:scheme,timezoneId:"Asia/Hong_Kong"});await context.route("**/*",route=>route.request().url().startsWith(`${origin}/`)?route.continue():route.abort());const page=await context.newPage(),errors=[],dialogs=[];page.setDefaultTimeout(10000);page.on("pageerror",error=>errors.push(error.message));page.on("dialog",async dialog=>{dialogs.push(dialog.message());await dialog.accept()})
    const email=()=>page.locator('textarea[placeholder="name@company.com"]'),button=name=>page.getByRole("button",{name,exact:true})
    const prefix=`${engineName}-${width}x${height}-${scheme}`
    // Native Safari/macOS uses Option-Tab for full controls in its default keyboard policy.
    // https://support.apple.com/guide/safari/keyboard-shortcuts-and-gestures-cpsh003/mac
    const keyboardTraversal=engineName==="webkit"&&process.platform==="darwin"?"Alt+Tab":"Tab"
    async function checkDialog(title,action){
      const modal=page.getByRole("heading",{name:title,exact:true}).locator("..")
      const bounds=await modal.boundingBox();assert.ok(bounds);assert.ok(bounds.x>=19&&bounds.x+bounds.width<=width-19&&bounds.y>=19&&bounds.y+bounds.height<=height-19,`Dialog exceeds padded viewport: ${JSON.stringify({title,width,height,bounds})}`)
      const overflow=await modal.evaluate(element=>({scrollWidth:element.scrollWidth,clientWidth:element.clientWidth}));assert.ok(overflow.scrollWidth<=overflow.clientWidth+1,`Dialog horizontal overflow: ${JSON.stringify({title,...overflow})}`)
      for(const field of await modal.locator('input[type="date"]').all()){const dateBounds=await field.boundingBox();assert.ok(dateBounds&&dateBounds.width>=179&&dateBounds.x>=bounds.x&&dateBounds.x+dateBounds.width<=bounds.x+bounds.width,`Date needs room for full year and picker: ${JSON.stringify({title,dateBounds,bounds})}`)}
      const target=button(action);await target.scrollIntoViewIfNeeded();const hit=await target.evaluate(element=>{const rect=element.getBoundingClientRect(),x=rect.left+rect.width/2,y=rect.top+rect.height/2;return{x,y,visible:x>=0&&x<innerWidth&&y>=0&&y<innerHeight&&element.contains(document.elementFromPoint(x,y))}});assert.equal(hit.visible,true,`Dialog action is not ordinarily reachable: ${JSON.stringify({title,action,hit})}`)
    }
    async function openEmail(){await button("Event calendar settings").click();await button("Edit Email List").click();await email().waitFor();await checkDialog("Event Update Email Recipients","Save")}
    async function openPeople(){await button("Event calendar settings").click();await button("Edit People List").click();await page.getByRole("heading",{name:"People Columns",exact:true}).waitFor();await checkDialog("People Columns","Save People")}
    async function load(){await page.goto(`${origin}/admin/eventcalendar?permission=${permission}`);await page.getByText("SYNTHETIC VERIFIED EVENT",{exact:true}).waitFor()}
    async function checkPlattsCalendar(){
      const title="PLATTS STARTS AT 12:00"
      const source="https://www.spglobal.com/energy/en/pricing-benchmarks/our-methodology/holiday"
      const nextDate=(offset)=>new Date(Date.parse(`${today}T00:00:00Z`)+offset*86400000).toISOString().slice(0,10)
      const existing={id:"platts-existing",title,startDate:nextDate(5),endDate:nextDate(5),people:[],tags:[],plattsClose:{time:"12:30",sourceUrl:source}}
      const payload=initial()
      payload.events[0].endDate=nextDate(3)
      payload.events.push(existing)
      payload.people=["VL","SC","OL","KZ","CY","MY","ML","NN","DT","LL","LC","JZ","KI"]
      reset(payload)
      access=permission
      if(permission==="none"||permission==="signedout"){
        await page.goto(`${origin}/admin/eventcalendar?permission=${permission}`)
        await page.getByText("Access Denied",{exact:true}).waitFor()
        assert.equal(await page.getByText(title,{exact:true}).count(),0)
        assert.equal(reads,0)
      }else{
        await load()
        const marketRow=page.getByRole("row").filter({hasText:title})
        const link=marketRow.getByRole("link",{name:"S&P source"})
        await link.waitFor()
        assert.equal(await marketRow.getByText(/MOC close/i).count(),0)
        assert.equal(await marketRow.locator("td").count(),2,"unassigned market timing spans the staff columns")
        assert.equal(await link.getAttribute("href"),source)
        for(const locator of [marketRow.getByText(title,{exact:true}),link]){
          assert.equal(await locator.evaluate(element=>{
            const bounds=element.getBoundingClientRect()
            return element.contains(document.elementFromPoint(bounds.right-2,bounds.top+bounds.height/2))
          }),true,"the name and source must be readable without horizontal scrolling")
        }
        await page.screenshot({path:join(output,`${prefix}-platts-${permission}.png`),fullPage:true})
        if(permission==="edit"){
          await button("Add Event").click()
          assert.equal(await button("Add Platts Dates").count(),0)
          await button("Event calendar settings").click()
          await button("Review Platts Schedule").click()
          const review=page.getByRole("dialog",{name:"Review Platts Schedule"})
          await review.getByText("Singapore Asia Oil · 2026, 2027",{exact:true}).waitFor()
          assert.equal(writes,0)
          const publisherDay=(day)=>`${day.slice(8)}-${["Jan","Feb","Mar","Apr","May","Jun","Jul","Aug","Sep","Oct","Nov","Dec"][Number(day.slice(5,7))-1]}-${day.slice(0,4)}`
          const notes="Asia-Pacific/Arab Gulf oil assessments and Market on Close process will be basis 12:30 pm Singapore time."
          const workbook=xlsx.utils.book_new()
          xlsx.utils.book_append_sheet(workbook,xlsx.utils.aoa_to_sheet([
            ["Year","Date","Commodity","Comments (Services)"],
            ...[existing.startDate,nextDate(6)].map(day=>[Number(day.slice(0,4)),publisherDay(day),"Oil",notes]),
          ]),"Schedule")
          await review.getByLabel("Choose an S&P schedule workbook").setInputFiles({
            name:"synthetic-platts-schedule.xlsx",mimeType:"application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
            buffer:xlsx.write(workbook,{bookType:"xlsx",type:"buffer"}),
          })
          await review.getByText("1 on the calendar · 1 to add",{exact:true}).waitFor()
          assert.equal(await review.getByLabel("Choose an S&P schedule workbook").evaluate(input=>input.files?.[0]?.name),"synthetic-platts-schedule.xlsx")
          await checkDialog("Review Platts Schedule","Apply Dates")
          await page.screenshot({path:join(output,`${prefix}-platts-review.png`),fullPage:true})
          await button("Apply Dates").click()
          await review.getByText("Platts date saved.",{exact:true}).waitFor()
          assert.equal(writes,1)
          assert.deepEqual(sideEffects,[])
          const saved=row.payload.events.filter(event=>event.title===title)
          assert.deepEqual(saved.map(event=>event.startDate),[existing.startDate,nextDate(6)])
          assert.equal(saved[0].id,existing.id)
          assert.equal(saved.every(event=>event.plattsClose.time==="12:30"),true)
          await load()
          assert.equal(await page.getByText(title,{exact:true}).count(),2)
          assert.equal(await page.getByText(/MOC close/i).count(),0)
        } else {
          await button("Event calendar settings").click()
          assert.equal(await button("Review Platts Schedule").isDisabled(),true)
        }
      }
    }
    const eventTitle=()=>page.getByText("SYNTHETIC VERIFIED EVENT",{exact:true})
    async function checkCancellationText(){
      const mark=page.getByText("(CANCELLED)",{exact:true});await mark.waitFor()
      const style=await mark.evaluate(el=>{const r=el.getBoundingClientRect(),s=getComputedStyle(el);return{visible:el===document.elementFromPoint(r.right-2,r.top+r.height/2),color:s.color,background:s.backgroundColor,weight:s.fontWeight,size:s.fontSize,titleSize:getComputedStyle(el.previousElementSibling).fontSize,followsTitle:el.previousElementSibling.textContent==="SYNTHETIC VERIFIED EVENT"}})
      assert.deepEqual(style,{visible:true,color:"rgb(215, 0, 21)",background:"rgba(0, 0, 0, 0)",weight:"400",size:"12px",titleSize:"12px",followsTitle:true})
      assert.equal(await eventTitle().evaluate(el=>getComputedStyle(el).textDecorationLine),"none","cancelled title has no underline or strike-through")
    }
    try{
      await checkPlattsCalendar()
      reset()
      access=permission
      if(permission==="none"||permission==="signedout"){await page.goto(`${origin}/admin/eventcalendar?permission=${permission}`);await page.getByText("Access Denied",{exact:true}).waitFor();assert.equal(reads,0);assert.equal(writes,0)}
      else {await load();assert.equal(await eventTitle().evaluate(el=>getComputedStyle(el).textDecorationLine),"none","active title is plain text in both permission modes");if(permission==="view"){await button("Event calendar settings").click();assert.equal(await button("Edit Email List").isDisabled(),true);assert.equal(await button("Edit People List").isDisabled(),true);reset({...initial(),events:[{...initial().events[0],cancelled:true}]});access="view";await load();await checkCancellationText();assert.equal(await button("SYNTHETIC VERIFIED EVENT").count(),0);assert.equal(writes,0)}
      else{
        await openEmail();assert.equal(await email().inputValue(),"office@example.test");await email().fill("keep-draft@example.test");mode="bad-ack";await button("Save").click();await until(()=>dialogs.length===1,"invalid ACK alert");assert.match(dialogs.at(-1),/could not be verified/);assert.equal(await email().inputValue(),"keep-draft@example.test");assert.equal(writes,1)
        await button("Cancel").click();await openEmail();assert.equal(await email().inputValue(),"office@example.test","invalidACK never installs claimed canonical state");await email().fill("keep-draft@example.test");mode="normal";await button("Save").click();await email().waitFor({state:"hidden"});assert.equal(writes,1,"lost-ACK exact retry is a no-op")
        await openPeople();await page.locator("textarea").fill("CY\nOL");mode="bad-ack";await button("Save People").click();await until(()=>dialogs.length===2,"invalid people ACK");assert.equal(await page.locator("textarea").inputValue(),"CY\nOL");mode="normal";await button("Save People").click();await page.getByRole("heading",{name:"People Columns",exact:true}).waitFor({state:"hidden"})
        await openEmail();await email().fill("retained-conflict@example.test");row.payload.emailRecipientsText="winner@example.test";row.updated_at="2026-10-16T01:00:00.000Z";const before=writes;await button("Save").click();await until(()=>dialogs.length===3,"conflict alert");assert.equal(await email().inputValue(),"retained-conflict@example.test");await button("Save").click();await until(()=>dialogs.length===4,"same pinned draft stays stale");assert.equal(writes,before)
        mode="malformed-read";await page.evaluate(()=>window.dispatchEvent(new Event("focus")));await page.getByRole("alert").filter({hasText:"Calendar refresh unavailable"}).waitFor();assert.equal(await email().inputValue(),"retained-conflict@example.test");await page.screenshot({path:join(output,`${prefix}-retained-draft.png`),fullPage:true});await button("Cancel").click();await page.screenshot({path:join(output,`${prefix}-refresh-warning.png`),fullPage:true})
        mode="hold-read";await page.evaluate(()=>window.dispatchEvent(new Event("focus")));await until(()=>heldReads.length===1,"first refresh held");row.payload.emailRecipientsText="newest@example.test";await page.evaluate(()=>window.dispatchEvent(new Event("focus")));await until(()=>heldReads.length===2,"second refresh held");heldReads[1].resolve();await wait(100);heldReads[0].resolve();await wait(100);mode="normal";await openEmail();assert.equal(await email().inputValue(),"newest@example.test","reversed refresh does not replace newer canonical value")
        await email().fill("");holdSave=true;await button("Save").click();await until(()=>Boolean(releaseSave),"held intentionalclear");assert.equal(await email().isDisabled(),true);assert.equal(await button("Cancel").isDisabled(),true);await page.screenshot({path:join(output,`${prefix}-pending-clear.png`),fullPage:true});releaseSave();holdSave=false;await email().waitFor({state:"hidden"});await openEmail();assert.equal(await email().inputValue(),"");await button("Cancel").click()
        reset();access="edit";await load();await page.getByText("SYNTHETIC VERIFIED EVENT",{exact:true}).dblclick();await page.getByRole("heading",{name:"Edit Event",exact:true}).waitFor();await checkDialog("Edit Event","Save");await page.screenshot({path:join(output,`${prefix}-event-editor.png`),fullPage:true});await page.getByLabel("Event",{exact:true}).fill("OLD ACCOUNT COMMITTED EVENT");holdSave=true;await button("Save").click();await until(()=>Boolean(releaseSave),"old account event ACK held");await page.evaluate(()=>window.__replaceCalendarAccount());await page.getByText("OLD ACCOUNT COMMITTED EVENT",{exact:true}).waitFor();await openEmail();await email().fill("second-owner-draft@example.test");const alertsBefore=dialogs.length;releaseSave();holdSave=false;await wait(120);assert.equal(await email().inputValue(),"second-owner-draft@example.test");assert.deepEqual(sideEffects,[],"inactive old event ACK must not dispatch sync or email under replacement account");assert.equal(dialogs.length,alertsBefore);await page.screenshot({path:join(output,`${prefix}-replacement-owner.png`),fullPage:true});await button("Cancel").click()
        reset({...initial(),people:Array.from({length:64},(_,index)=>`P${String(index+1).padStart(2,"0")}`)});access="edit";await load();await page.getByText("SYNTHETIC VERIFIED EVENT",{exact:true}).dblclick();await page.getByRole("heading",{name:"Edit Event",exact:true}).waitFor();await checkDialog("Edit Event","Save");if(width<=390){const scroll=await page.getByRole("dialog",{name:"Edit Event",exact:true}).evaluate(element=>({top:element.scrollTop,client:element.clientHeight,total:element.scrollHeight}));if(height<=844)assert.ok(scroll.total>scroll.client&&scroll.top>0,`Short viewport scroll reaches actions: ${JSON.stringify(scroll)}`)}await button("Cancel").focus();await page.keyboard.press(keyboardTraversal);assert.equal(await button("Save").evaluate(element=>element===document.activeElement),true,"Save remains keyboard reachable after inner scroll");await page.screenshot({path:join(output,`${prefix}-long-event-editor.png`),fullPage:true});await button("Cancel").click();await page.getByRole("heading",{name:"Edit Event",exact:true}).waitFor({state:"hidden"})
        reset();access="edit";await load();await button("Add Event").click();await button("Add Recurrent Event").click();await page.getByRole("heading",{name:"Recurrent Event",exact:true}).waitFor();await checkDialog("Recurrent Event","Save");await page.screenshot({path:join(output,`${prefix}-recurrent.png`),fullPage:true});await button("Cancel").click()
        await button("Send Leave Request").click();await page.getByRole("heading",{name:"Leave Request",exact:true}).waitFor();await checkDialog("Leave Request","Send");await page.screenshot({path:join(output,`${prefix}-leave.png`),fullPage:true});await button("Cancel").click()
        await button("Event calendar settings").click();await button("Review HK Holidays").click();await page.getByRole("heading",{name:"Review Holiday Updates",exact:true}).waitFor();await checkDialog("Review Holiday Updates","Cancel");await page.screenshot({path:join(output,`${prefix}-holiday-preview.png`),fullPage:true});await button("Cancel").click()
        await page.getByText("SYNTHETIC VERIFIED EVENT",{exact:true}).dblclick();await page.getByRole("heading",{name:"Edit Event",exact:true}).waitFor();await button("Save").click();await page.getByRole("heading",{name:"Send Event Update?",exact:true}).waitFor();await checkDialog("Send Event Update?","Yes, Send");await page.screenshot({path:join(output,`${prefix}-email-prompt.png`),fullPage:true});await button("No").click();assert.equal(sideEffects.some(path=>path!=="/api/event-calendar/google-sync"),false,"Dialog layout checks never send update emails; normal event save only uses the synthetic sync transport")
        const booking=initial();booking.events[0].eventType="Meeting Room";reset(booking);await load()
        await button("SYNTHETIC VERIFIED EVENT").click();await checkDialog("Edit Event","Cancel Event");assert.equal(await button("Delete Event").isVisible(),true);await page.screenshot({path:join(output,`${prefix}-cancellation-actions.png`),fullPage:true})
        await button("Cancel Event").click();await checkDialog("Email the Cancellation?","Yes, Send");await page.getByText(/Room release is queued/).waitFor();await page.screenshot({path:join(output,`${prefix}-cancellation-prompt.png`),fullPage:true})
        assert.deepEqual(row.payload.events,[{...booking.events[0],cancelled:true}]);assert.deepEqual(row.payload.deletedEventIds,[]);assert.equal(writes,1)
        await until(()=>requests.some(item=>item.path==="/api/event-calendar/google-sync"),"room sync starts after committed cancellation");assert.deepEqual(requests.find(item=>item.path==="/api/event-calendar/google-sync").body,{eventIds:["synthetic"]})
        assert.equal(sideEffects.includes("/api/event-calendar/email-notify"),false,"prompt alone never emails")
        if(width===390&&height===844&&scheme==="light"){await button("Yes, Send").click();await until(()=>requests.some(item=>item.path==="/api/event-calendar/email-notify"),"explicit opt-in sends update");const notice=requests.find(item=>item.path==="/api/event-calendar/email-notify").body;assert.equal(notice.action,"cancelled");assert.equal(notice.event.cancelled,true);await page.getByRole("heading",{name:"Email the Cancellation?"}).waitFor({state:"hidden"})}
        else {await button("No").click();assert.equal(sideEffects.includes("/api/event-calendar/email-notify"),false,"declining never emails")}
        await load();await checkCancellationText();assert.equal(await page.getByText("MEETING ROOM BOOKED",{exact:true}).count(),0);await page.screenshot({path:join(output,`${prefix}-cancelled-row.png`),fullPage:true})
        await button("SYNTHETIC VERIFIED EVENT").click();await checkDialog("Cancelled Event","Close");assert.equal(await button("Save").count(),0);assert.equal(await button("Cancel Event").count(),0);await button("Close").click()
        reset({events:[],people:[],emailRecipientsText:""});access="edit";await page.goto(`${origin}/admin/eventcalendar?permission=edit`);await button("Event calendar settings").waitFor();await openPeople();assert.equal(await page.locator("textarea").inputValue(),"");await button("Cancel").click();await openEmail();assert.equal(await email().inputValue(),"");await button("Cancel").click()
        reset({events:[]});access="edit";await page.goto(`${origin}/admin/eventcalendar?permission=edit`);await button("Event calendar settings").waitFor();await openPeople();assert.equal((await page.locator("textarea").inputValue()).includes("STALE CACHE"),false);await button("Cancel").click();await openEmail();assert.equal(await email().inputValue(),"");await button("Cancel").click()
        reset();access="edit";mode="malformed-read";await page.goto(`${origin}/admin/eventcalendar?permission=edit`);await page.getByRole("alert").filter({hasText:"Shared calendar unavailable"}).waitFor();assert.equal(await button("Event calendar settings").count(),0);assert.equal(writes,0,"client also refuses malformed successful HTTP reads")
        reset({events:"BROKEN",people:"BROKEN",emailRecipientsText:{}});access="edit";await page.goto(`${origin}/admin/eventcalendar?permission=edit`);await page.getByRole("alert").filter({hasText:"Shared calendar unavailable"}).waitFor();assert.equal(await button("Event calendar settings").count(),0);assert.equal(writes,0)
      }}
      const overflow=await page.evaluate(()=>({document:document.documentElement.scrollWidth,viewport:innerWidth}));assert.ok(overflow.document<=overflow.viewport+1,JSON.stringify(overflow));assert.deepEqual(errors,[])
      await page.screenshot({path:join(output,`${prefix}-${permission}.png`),fullPage:true});results.push({engine:engineName,width,height,scheme,permission,keyboardTraversal,pass:true});console.log(`PASS ${engineName} ${width}x${height} ${scheme} ${permission}`)
    }catch(error){await page.screenshot({path:join(output,`${prefix}-${permission}-failure.png`),fullPage:true});writeFileSync(join(output,`${prefix}-${permission}-failure-geometry.json`),JSON.stringify(await page.evaluate(()=>({viewport:{width:innerWidth,height:innerHeight},buttons:[...document.querySelectorAll("button")].filter(element=>/^(Save|Cancel|Delete Event|Save People)$/.test(element.textContent)).map(element=>{const r=element.getBoundingClientRect();return{text:element.textContent,x:r.x,y:r.y,width:r.width,height:r.height,right:r.right,bottom:r.bottom}})})),null,2));throw error}finally{for(const held of heldReads)held.resolve();releaseSave?.();await context.close()}
  }}finally{await browser.close()}}}finally{server.closeAllConnections();await new Promise(resolve=>server.close(resolve))}
  writeFileSync(join(output,"verification.json"),JSON.stringify({scope:"Actual calendar/navigation/guard/compiledCSS+actualGET/PATCH/CAS; synthetic isolated transport only",results,passed:results.length,limitations:["Both OS color preferences are exercised; the current FCUNO admin palette is fixed rather than a separate dark site theme.","Synthetic authenticated identities, provider and database transports; no physical-device, hosted data, real email or provider recovery claim."],personalBrowserUsed:false,ownedBrowsersClosed:true},null,2)+"\n");assert.equal(results.length,112);console.log(`Evidence ${output}`)
}
main().catch(error=>{console.error(error);process.exitCode=1})
