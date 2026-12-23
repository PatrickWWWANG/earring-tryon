/* Warm drop classifier. All inputs are local to a lobe window in removal.js.
 * Rebuild the bundled weights with python tools/train-drops.py. */
(function (root) {
  'use strict';
  const learned = {"center":[0.1068524,0.3169462,0.4031547,0.5906374,0.49412,0.0586398,0.0614427,147.4770969,46.6474078,51.9553077,5.3078999,0.7352518,0.5714332,0.7915118],"scale":[0.0354956,0.109807,0.2547602,0.1674055,0.3178201,0.0345343,0.0350743,28.0755438,12.9637161,18.3579431,23.3739912,0.3561861,0.4029711,0.3072856],"hidden":[[0.3028237,-0.0839965,-0.8272971,-0.0307006,-2.3441227,-0.211451,0.1086004,0.1611785,-0.0883569,-0.9386418,-0.92859,-1.1180166,-0.2593199,0.3258222],[0.0799708,0.5189715,-0.1976276,-0.3624469,0.2232112,0.0818144,-0.0204894,0.6037902,-1.1850516,-0.5013484,-0.055085,-0.1486512,0.2181253,-0.1086997],[-0.1567784,0.1389605,0.6306322,2.0422641,-0.0954359,-0.0266022,-0.0600901,-0.0654966,-0.0863033,0.4341497,-0.0339628,-2.3915157,0.0034405,-0.0890213],[-0.1145839,0.7725779,0.6850497,1.8988438,-1.3490249,-0.1138447,-0.0367928,-0.0877195,-0.3681725,-1.2347742,-0.9528226,-0.0803073,-0.0876271,0.1421678],[2.3005241,-0.1716196,0.6498747,-0.7313784,-0.9585682,0.2328552,0.2451189,-0.0187756,0.0066859,0.19069,-0.0701947,-0.2229801,-0.2229172,0.113638],[0.7765909,0.2170712,0.0767131,-0.1319122,-0.8780073,0.0934275,-0.3289231,0.5238256,-0.2086014,-0.0794044,-0.1334582,-0.6581974,0.5507337,0.1381134],[-1.254695,-0.4447133,-1.856586,1.4163494,-0.9583414,-0.2155927,0.0370393,-0.1391498,-0.2841868,-0.1984112,0.1686786,-0.351908,0.0772444,-0.1833259],[-0.1062716,0.3952883,-0.3382461,-0.6207072,1.0539203,0.0229844,0.0919385,-0.2345244,0.3220841,0.416581,-0.0815595,-1.2739047,0.030212,-0.048652],[-0.3034642,0.2435925,0.733892,1.5617825,-0.0993357,-0.112846,0.0469851,0.1535622,0.4063147,0.8808582,0.9884823,0.0600108,0.0908536,0.0296564],[-0.4094208,0.2069492,0.4951967,0.4901223,0.5149755,0.1955737,0.0245058,0.6478058,0.3780334,0.7281042,0.0019428,0.1085202,0.1751873,-0.0513057],[-0.1322826,-0.7217053,0.3432838,0.6722393,0.2164072,-0.4168891,0.2069317,-0.095369,-0.6829005,-1.4454796,-0.7610816,0.1280531,0.1068871,-0.153498],[-0.4188263,-0.6538847,1.8877991,-0.245651,2.7183667,-0.0625349,-0.0574191,-0.1388337,-0.0033474,-0.5407283,0.1398494,0.3969505,0.0831476,0.0179231]],"bias":[0.3836544,0.0921939,-0.2272336,-1.989158,-0.9986713,0.1894373,-0.4945051,-0.0830937,2.5613891,-0.8878006,0.2916776,0.2178448],"output":[3.4417339,-0.8400984,-3.1671236,-3.8745037,2.9453595,1.2010944,2.4159935,-1.8518571,3.9106819,-1.3267128,-1.6934067,-2.7867806],"offset":-2.2255069};

  function features({w,h,data,unit,px,py}, {pixels,left,right,top,bottom}) {
    const width=right-left+1, height=bottom-top+1, n=pixels.length;
    const rows=new Uint16Array(height);
    const mask=new Uint8Array(w*h);
    for (const p of pixels) {
      mask[p]=1;
      rows[Math.floor(p/w)-top]++;
    }
    // The connector can be only a few pixels wide, or absent entirely
    // where the clasp disappears against the hair.
    const bands=new Float64Array(12);
    for (let i=0;i<height;i++) bands[Math.floor(i*12/height)]+=rows[i];
    let waist=1;
    for (let i=1;i<9;i++) {
      const before=Math.max(...bands.subarray(0,i));
      const after=Math.max(...bands.subarray(i+1));
      waist=Math.min(waist,bands[i]/Math.max(1,Math.min(before,after)));
    }
    const step=Math.max(1,Math.round(unit*0.009));
    const directions=[1,-1,w,-w];
    let green=0,rg=0,gb=0,amber=0,outer=0,dark=0,sharp=0;
    for (const p of pixels) {
      const k=3*p,r=data[k],g=data[k+1],b=data[k+2];
      green+=g; rg+=r-g; gb+=g-b;
      if (r>105 && r-g>5 && g-b>25 && 2*g-r-b>-12) amber++;
      const x=p%w;
      for (const d of directions) {
        if (mask[p+d] || d===1 && x>=w-step || d===-1 && x<step) continue;
        const q=p+d*step;
        if (q<0 || q>=mask.length || mask[q]) continue;
        outer++;
        if (data[3*q+1]<88) dark++;
        if (Math.abs(g-data[3*q+1])>28) sharp++;
      }
    }
    return [width/unit,height/unit,width/height,n/(height*width),waist,
      Math.abs((left+right+1)/2-px)/unit,Math.abs(top-py)/unit,
      green/n,rg/n,gb/n,(gb-rg)/n,amber/n,dark/Math.max(1,outer),sharp/Math.max(1,outer)];
  }

  function score(view,piece) {
    if (!piece?.pixels?.length || !(view.unit>0) || !learned) return 0;
    const input=features(view,piece);
    if (input[5]>0.23 || input[6]>0.21 || input[0]>0.27 ||
        input[1]<0.09 || input[1]>0.61) return 0;
    const {center,scale,hidden,bias,output,offset}=learned;
    let z=offset;
    for (let j=0; j<hidden.length; j++) {
      let a=bias[j];
      for (let i=0;i<input.length;i++) {
        const value=(input[i]-center[i])/scale[i];
        a+=hidden[j][i]*Math.max(-4,Math.min(4,value));
      }
      z+=output[j]*Math.tanh(a);
    }
    return 1/(1+Math.exp(-z));
  }
  const api={score,threshold:0.995};
  if (typeof module==='object' && module.exports) module.exports={...api,features};
  else root.TryDropModel=Object.freeze(api);
})(globalThis);
