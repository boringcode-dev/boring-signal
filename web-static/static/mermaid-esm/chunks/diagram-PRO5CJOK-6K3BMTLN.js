import{a as z}from"./chunk-BZT6B5BA.js";import{a as E}from"./chunk-4BTQGWI6.js";import"./chunk-JVJ3S2F3.js";import"./chunk-CCA7NK5J.js";import"./chunk-ONHWFUCW.js";import"./chunk-ROOLDMAX.js";import"./chunk-K2X4BABM.js";import"./chunk-P74XV6RN.js";import"./chunk-B2FU6DLJ.js";import"./chunk-FNUIJKBU.js";import"./chunk-SDP726IL.js";import"./chunk-IA5FKZYG.js";import"./chunk-VCTUKTJW.js";import"./chunk-PXXWDSJM.js";import"./chunk-CWVLW5Q5.js";import"./chunk-VZ5IACZ5.js";import"./chunk-F3VAAFTH.js";import"./chunk-INEYJXSM.js";import{a as P}from"./chunk-ANYGWAL7.js";import{o as u}from"./chunk-3V25UJO4.js";import"./chunk-DUGKBEOY.js";import{O as x,T as y,U as $,V as B,W as C,X as S,Y as D,Z as T,j as w,t as v}from"./chunk-QO7UHQXZ.js";import{b}from"./chunk-MFJOR5PW.js";import{a as g}from"./chunk-HAKEUQOV.js";var N=w.packet,F=class{constructor(){this.packet=[],this.setAccTitle=$,this.getAccTitle=B,this.setDiagramTitle=D,this.getDiagramTitle=T,this.getAccDescription=S,this.setAccDescription=C}static{g(this,"PacketDB")}getConfig(){let t=u({...N,...v().packet});return t.showBits&&(t.paddingY+=10),t}getPacket(){return this.packet}pushWord(t){t.length>0&&this.packet.push(t)}clear(){y(),this.packet=[]}},L=1e4,M=g((t,e)=>{z(t,e);let a=-1,o=[],n=1,{bitsPerRow:l}=e.getConfig();for(let{start:r,end:s,bits:p,label:c}of t.blocks){if(r!==void 0&&s!==void 0&&s<r)throw new Error(`Packet block ${r} - ${s} is invalid. End must be greater than start.`);if(r??=a+1,r!==a+1)throw new Error(`Packet block ${r} - ${s??r} is not contiguous. It should start from ${a+1}.`);if(p===0)throw new Error(`Packet block ${r} is invalid. Cannot have a zero bit field.`);for(s??=r+(p??1)-1,p??=s-r+1,a=s,b.debug(`Packet block ${r} - ${a} with label ${c}`);o.length<=l+1&&e.getPacket().length<L;){let[d,i]=Y({start:r,end:s,bits:p,label:c},n,l);if(o.push(d),d.end+1===n*l&&(e.pushWord(o),o=[],n++),!i)break;({start:r,end:s,bits:p,label:c}=i)}}e.pushWord(o)},"populate"),Y=g((t,e,a)=>{if(t.start===void 0)throw new Error("start should have been set during first phase");if(t.end===void 0)throw new Error("end should have been set during first phase");if(t.start>t.end)throw new Error(`Block start ${t.start} is greater than block end ${t.end}.`);if(t.end+1<=e*a)return[t,void 0];let o=e*a-1,n=e*a;return[{start:t.start,end:o,label:t.label,bits:o-t.start},{start:n,end:t.end,label:t.label,bits:t.end-n}]},"getNextFittingBlock"),A={parser:{yy:void 0},parse:g(async t=>{let e=await E("packet",t),a=A.parser?.yy;if(!(a instanceof F))throw new Error("parser.parser?.yy was not a PacketDB. This is due to a bug within Mermaid, please report this issue at https://github.com/mermaid-js/mermaid/issues.");b.debug(e),M(e,a)},"parse")},I=g((t,e,a,o)=>{let n=o.db,l=n.getConfig(),{rowHeight:r,paddingY:s,bitWidth:p,bitsPerRow:c}=l,d=n.getPacket(),i=n.getDiagramTitle(),h=r+s,m=h*(d.length+1)-(i?0:r),f=p*c+2,k=P(e);k.attr("viewBox",`0 0 ${f} ${m}`),x(k,m,f,l.useMaxWidth);for(let[W,_]of d.entries())O(k,_,W,l);k.append("text").text(i).attr("x",f/2).attr("y",m-h/2).attr("dominant-baseline","middle").attr("text-anchor","middle").attr("class","packetTitle")},"draw"),O=g((t,e,a,{rowHeight:o,paddingX:n,paddingY:l,bitWidth:r,bitsPerRow:s,showBits:p})=>{let c=t.append("g"),d=a*(o+l)+l;for(let i of e){let h=i.start%s*r+1,m=(i.end-i.start+1)*r-n;if(c.append("rect").attr("x",h).attr("y",d).attr("width",m).attr("height",o).attr("class","packetBlock"),c.append("text").attr("x",h+m/2).attr("y",d+o/2).attr("class","packetLabel").attr("dominant-baseline","middle").attr("text-anchor","middle").text(i.label),!p)continue;let f=i.end===i.start,k=d-2;c.append("text").attr("x",h+(f?m/2:0)).attr("y",k).attr("class","packetByte start").attr("dominant-baseline","auto").attr("text-anchor",f?"middle":"start").text(i.start),f||c.append("text").attr("x",h+m).attr("y",k).attr("class","packetByte end").attr("dominant-baseline","auto").attr("text-anchor","end").text(i.end)}},"drawWord"),j={draw:I},G={byteFontSize:"10px",startByteColor:"black",endByteColor:"black",labelColor:"black",labelFontSize:"12px",titleColor:"black",titleFontSize:"14px",blockStrokeColor:"black",blockStrokeWidth:"1",blockFillColor:"#efefef"},H=g(({packet:t}={})=>{let e=u(G,t);return`
	.packetByte {
		font-size: ${e.byteFontSize};
	}
	.packetByte.start {
		fill: ${e.startByteColor};
	}
	.packetByte.end {
		fill: ${e.endByteColor};
	}
	.packetLabel {
		fill: ${e.labelColor};
		font-size: ${e.labelFontSize};
	}
	.packetTitle {
		fill: ${e.titleColor};
		font-size: ${e.titleFontSize};
	}
	.packetBlock {
		stroke: ${e.blockStrokeColor};
		stroke-width: ${e.blockStrokeWidth};
		fill: ${e.blockFillColor};
	}
	`},"styles"),ft={parser:A,get db(){return new F},renderer:j,styles:H};export{ft as diagram};
