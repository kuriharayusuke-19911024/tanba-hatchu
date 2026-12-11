// 毎月1日のLINE送信：去年の同じ月の出荷実績（アゲル注文書）× 今年の伸び率 から「今月の見込み」を出し、
// 今の在庫と比べて「何日分あるか・いつまでに何を仕込む／仕入れるか」を食品グループへ送る。
// index.html の buildForecast をそのまま使う（作業指示LINEの「14日の見込み」と同じ計算を1か月分にしたもの）。
// 環境変数: DRY_RUN=1 … 送信しない（文面の確認だけ）
//           KITCHEN_GROUP_ID … 送信先（未指定なら Supabase の cfg_kitchen 行）
//           TARGET_MONTH … 対象の月（YYYY-MM。未指定なら今月）
process.env.TZ="Asia/Tokyo";
const fs=require("fs");const vm=require("vm");const path=require("path");
const APP_URL="https://tanba-hatchu.vercel.app";
const html=fs.readFileSync(path.join(__dirname,"..","index.html"),"utf8");
const src=[...html.matchAll(/<script>([\s\S]*?)<\/script>/g)].map(m=>m[1]).join("\n");
const el={innerHTML:"",value:"",checked:false,classList:{add(){},remove(){}},style:{},textContent:"",disabled:false,focus(){}};
const sandbox={
  console,fetch,setTimeout,clearTimeout,Promise,JSON,Math,Date,Number,String,Object,Array,parseInt,parseFloat,isNaN,encodeURIComponent,
  window:{addEventListener(){},location:{href:""}},
  document:{getElementById(){return el;},querySelector(){return el;},querySelectorAll(){return [];},addEventListener(){},body:{classList:{add(){},remove(){}},appendChild(){},removeChild(){}},createElement(){return Object.assign({},el,{getContext(){return {drawImage(){}};},toDataURL(){return "";}});}},
  alert(m){console.log("[alert]",m);},confirm(){return true;},prompt(){return null;},
  localStorage:{getItem(){return null;},setItem(){},removeItem(){}},
  navigator:{},FileReader:function(){},Image:function(){},performance:{getEntriesByType(){return [];}},
};
sandbox.window.document=sandbox.document;sandbox.globalThis=sandbox;
vm.createContext(sandbox);vm.runInContext(src,sandbox);const S=sandbox;
const p=fn=>new Promise(res=>fn(res));
const fmt=n=>Math.round(n).toLocaleString("ja-JP");

// 月初の文面を作る
function buildMonthlyMessage(ym){
  const first=ym+"-01";const dim=S.fcDaysInMonth(ym);const F=S.buildForecast(first,dim);
  const mLabel=parseInt(ym.slice(5,7))+"月";
  const L=["【"+mLabel+"の在庫の目安】","去年の"+mLabel+"の出荷実績 × 今年の伸び率（全体 "+Math.round((F?F.growth:1)*100)+"%）から出した目安です。実際の発注で前後します。"];
  if(!F||!F.rows.length){L.push("・去年のデータが無いため、今月は目安を出せませんでした。");return L.join("\n");}
  const procRows=F.rows.filter(r=>r.proc), rawRows=F.rows.filter(r=>!r.proc);
  const lineOf=r=>{
    const perDay=r.need/dim; const daysLeft=perDay>0?Math.floor(r.stock/perDay):999;
    const until=daysLeft>=dim?"今月分は足りる見込み":"約"+daysLeft+"日分（"+S.fcAddDays(first,daysLeft).slice(5).replace("-","/")+"ごろ切れる）";
    let s="・"+r.n+"：今月 約"+fmt(r.need)+r.u+" 出る見込み／在庫 "+fmt(r.stock)+r.u+" → "+until;
    if(r.short>0)s+="／"+(r.proc?"仕込み":"仕入れ")+"目安 あと"+fmt(r.short)+r.u;
    return s;};
  if(procRows.length){L.push("","■ 加工品（仕込み）");procRows.forEach(r=>L.push(lineOf(r)));}
  if(rawRows.length){L.push("","■ 仕入れ品");rawRows.forEach(r=>L.push(lineOf(r)));}
  // 去年のこの月の出荷実績（注文書の単位）
  const ly=(parseInt(ym.slice(0,4))-1)+ym.slice(4);const md=S.histMonthData(ly,"all");
  const names={};(S.HIST.items||[]).forEach(x=>{names[x.k]=x;});
  const hist=Object.keys(md).filter(k=>md[k]>0&&names[k]).sort((a,b)=>md[b]-md[a]).map(k=>names[k].n+" "+fmt(md[k])+(names[k].u||""));
  if(hist.length)L.push("","■ 去年の"+mLabel+"の出荷（参考）","・"+hist.join("／"));
  L.push("","※ 在庫タブの数が実際と違うときは、先に在庫を直してください。詳しくはアプリ → "+APP_URL);
  return L.join("\n");
}
module.exports={buildMonthlyMessage};
if(require.main!==module)return;

(async()=>{
  await p(S.loadProductCfg);await p(S.loadOrders);await p(S.loadStockFromCloud);
  try{S.HIST=JSON.parse(fs.readFileSync(path.join(__dirname,"..","data","history.json"),"utf8"));}catch(e){console.error("過去データ(history.json)を読めませんでした。中止します。");process.exit(1);}
  if(!Object.keys(S._cloudStock||{}).length){console.error("Supabaseからデータを読めませんでした。中止します。");process.exit(1);}
  const ym=process.env.TARGET_MONTH||S.today().slice(0,7);
  const text=buildMonthlyMessage(ym);
  console.log("===== 文面 =====\n"+text+"\n================");
  if(process.env.DRY_RUN==="1"){console.log("DRY_RUN=1 のため送信しません");return;}
  // 同じ月に2回送らない
  try{const r0=await S.supaFetch("GET","stock_items?select=name&id=eq.cfg_monthly_sent");const d0=await r0.json();
    if(Array.isArray(d0)&&d0.length&&d0[0].name===ym){console.log("今月分はすでに送信済み（"+ym+"）。送信しません");return;}}catch(e){console.warn("送信済み記録を読めませんでした",e);}
  let to=process.env.KITCHEN_GROUP_ID||"";
  if(!to){const r=await S.supaFetch("GET","stock_items?select=name&id=eq.cfg_kitchen");const d=await r.json();if(Array.isArray(d)&&d.length){try{to=JSON.parse(d[0].name).groupId||"";}catch(e){}}}
  if(!to){console.error("送信先（食品グループID）が未設定です");process.exit(1);}
  const r=await fetch(S.GAS_URL,{method:"POST",headers:{"Content-Type":"text/plain"},body:JSON.stringify({type:"push",to,message:text})});
  const t=await r.text();console.log("send:",t);
  if(!t.includes('"ok":true'))process.exit(1);
  try{await S.supaFetch("POST","stock_items?on_conflict=id",{id:"cfg_monthly_sent",name:ym,stock:0});}catch(e){console.warn("送信済み記録失敗",e);}
})().catch(e=>{console.error(e);process.exit(1);});
