import { phase, ease, haze } from './shared.js'

// Expanding billows. The inner surface stays incandescent as the outer edge cools.
function fireball({T,group}) {
  const material = new T.ShaderMaterial({
    uniforms:{age:{value:0}},transparent:true,depthWrite:false,
    vertexShader:`
      uniform float age;
      varying vec3 p;
      varying vec3 n;
      varying float heat;
      void main() {
        p = position;
        float wobble = sin(p.x*7. + age*10.) * cos(p.y*6. + age*8.) * sin(p.z*8.);
        vec4 local = instanceMatrix * vec4(position*(1. + wobble*.15), 1.);
        n = normalize(mat3(instanceMatrix)*normal);
        heat = 1. - length(local.xy)*.33;
        gl_Position = projectionMatrix * modelViewMatrix * local;
      }
    `,
    fragmentShader:`
      uniform float age;
      varying vec3 p;
      varying vec3 n;
      varying float heat;
      void main() {
        float curls = sin(7.*p.x + 3.*sin(5.*p.y+age*10.))*cos(8.*p.z+age*9.);
        float edge = smoothstep(.03,.63,n.z);
        float level = heat + curls*.14 + .21*n.z - age*1.32;
        vec3 smoke = mix(vec3(.045,.024,.026),vec3(.24,.108,.074),.5+.5*n.y);
        vec3 fire = mix(vec3(.92,.034,.004),vec3(1.,.39,.012),smoothstep(.03,.54,level));
        fire = mix(fire,vec3(1.,.96,.49),smoothstep(.46,.86,level));
        vec3 color = mix(smoke,fire,smoothstep(-.14,.26,level));
        gl_FragColor = vec4(color,edge*(1.-smoothstep(.47,1.,age)));
        #include <colorspace_fragment>
      }
    `
  })
  const cloud = new T.InstancedMesh(new T.IcosahedronGeometry(1,3),material,24)
  cloud.frustumCulled = false
  cloud.renderOrder = 2
  group.add(cloud)
  const puff = new T.Object3D()
  return age => {
    cloud.visible = age>0 && age<1
    if(!cloud.visible)return
    material.uniforms.age.value = age
    for(let i=0;i<cloud.count;i++){
      const a = i*2.4
      const d = ease(age)*(1.55+(i%4)*.21)
      const r = d*(i<16?1:.56)
      const lift = .98*age*age
      puff.position.set(Math.cos(a)*r,-.23+lift+Math.sin(a)*r*.79,i<16?-.46:0)
      puff.scale.setScalar((.59+.08*(i%5))*(1-age*.54))
      puff.rotation.set(i+age,-age*1.4,a-.31*age)
      puff.updateMatrix()
      cloud.setMatrixAt(i,puff.matrix)
    }
    cloud.instanceMatrix.needsUpdate = true
  }
}

export function blast(ctx,hit) {
  const {T,group} = ctx
  const cloud = fireball(ctx)
  const fire = haze(T,group,[[0,'#fffff4'],[.24,'#fff7ae'],[.53,'#ff971dbe'],[1,'#f8250000']],5.3,1.3)
  fire.material.blending = T.AdditiveBlending
  fire.renderOrder = 3
  fire.position.y = -.24
  const streaks = new T.InstancedMesh(new T.OctahedronGeometry(1),
    new T.MeshBasicMaterial({transparent:true,depthWrite:false,blending:T.AdditiveBlending}),72)
  streaks.frustumCulled = false
  streaks.renderOrder = 4
  group.add(streaks)
  for(let i=0;i<streaks.count;i++)
    streaks.setColorAt(i,new T.Color([0xff6d16,0xfff3b8,0xffcd47][i%3]))
  const part = new T.Object3D()
  return t => {
    const age = phase(t,hit,hit+.45)
    cloud(age)
    const light = phase(t,hit-.03,hit+.24)
    fire.material.opacity = Math.min(1,light*9)*(1-light)**2*1.35
    fire.scale.setScalar(.4+ease(light))
    streaks.visible = age>0 && age<1
    if (!streaks.visible) return
    for(let i=0;i<streaks.count;i++){
      const a = i*2.4
      const speed = 1.8+.31*(i%7)
      const r = speed*(1-(1-age)**4)
      const w = .012+.007*(i%4)
      part.position.set(Math.cos(a)*r,-.26+Math.sin(a)*r*.8+.52*age-age*age,1+Math.cos(i*7)*.42)
      part.rotation.z = a-Math.PI/2
      part.scale.set(w,w+.54*(1-age)**6,w).multiplyScalar(1-age**2)
      part.updateMatrix()
      streaks.setMatrixAt(i,part.matrix)
    }
    streaks.instanceMatrix.needsUpdate = true
  }
}
