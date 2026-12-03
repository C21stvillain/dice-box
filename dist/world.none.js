var R = Object.defineProperty;
var I = (t, e, o) => e in t ? R(t, e, { enumerable: !0, configurable: !0, writable: !0, value: o }) : t[e] = o;
var f = (t, e, o) => (I(t, typeof e != "symbol" ? e + "" : e, o), o), g = (t, e, o) => {
  if (!e.has(t))
    throw TypeError("Cannot " + o);
};
var s = (t, e, o) => (g(t, e, "read from private field"), o ? o.call(t) : e.get(t)), h = (t, e, o) => {
  if (e.has(t))
    throw TypeError("Cannot add the same private member more than once");
  e instanceof WeakSet ? e.add(t) : e.set(t, o);
}, c = (t, e, o, i) => (g(t, e, "write to private field"), i ? i.call(t, o) : e.set(t, o), o);
var r = (t, e, o, i) => ({
  set _(n) {
    c(t, e, n, o);
  },
  get _() {
    return s(t, e, i);
  }
});
import { D as C, p as D } from "./percentile.js";
import "./dice-box.es.js";
var v, l, u, a, d, m;
class O {
  constructor(e) {
    f(this, "config");
    h(this, v, void 0);
    f(this, "initialized", !1);
    h(this, l, {});
    h(this, u, 0);
    h(this, a, 0);
    h(this, d, []);
    h(this, m, void 0);
    f(this, "noop", () => {
    });
    this.onInitComplete = e.onInitComplete || this.noop, this.onThemeLoaded = e.onThemeLoaded || this.noop, this.onRollResult = e.onRollResult || this.noop, this.onRollComplete = e.onRollComplete || this.noop, this.onDieRemoved = e.onDieRemoved || this.noop, this.initialized = this.initScene(e);
  }
  async initScene(e) {
    this.config = e.options, this.onInitComplete();
  }
  resize() {
  }
  loadTheme() {
    return Promise.resolve();
  }
  updateConfig(e) {
    Object.assign(this.config, e);
  }
  addNonDie(e) {
    console.log("die", e), clearTimeout(s(this, m));
    const { id: o, value: i, ...n } = e, p = {
      id: o,
      value: i,
      config: n
    };
    s(this, l)[o] = p, s(this, d).push(setTimeout(() => {
      this.handleAsleep(p);
    }, r(this, u)._++ * this.config.delay)), c(this, m, setTimeout(() => {
      this.onRollComplete();
    }, 500));
  }
  add(e) {
    console.log("add die"), this.addNonDie(e);
  }
  remove(e) {
    console.log("remove die");
    const o = s(this, l)[e.id];
    o.hasOwnProperty("d10Instance") && (delete s(this, l)[o.d10Instance.id], r(this, a)._--), delete s(this, l)[e.id], r(this, a)._--, this.onDieRemoved(e.rollId);
  }
  clear() {
    !Object.keys(s(this, l)).length && !s(this, a) || (s(this, d).forEach((e) => clearTimeout(e)), Object.values(s(this, l)).forEach((e) => {
      e.mesh && e.mesh.dispose();
    }), c(this, l, {}), c(this, u, 0), c(this, a, 0));
  }
  // handle the position updates from the physics worker. It's a simple flat array of numbers for quick and easy transfer
  async handleAsleep(e) {
    var o, i;
    if (e.asleep = !0, await C.getRollResult(e), e.d10Instance || e.dieParent) {
      if ((o = e == null ? void 0 : e.d10Instance) != null && o.asleep || (i = e == null ? void 0 : e.dieParent) != null && i.asleep) {
        const n = e.config.sides === 100 ? e : e.dieParent, p = e.config.sides === 10 ? e : e.d10Instance;
        n.value = D(n.value, p.value), this.onRollResult({
          rollId: n.config.rollId,
          value: n.value
        });
      }
    } else
      e.config.sides === 10 && e.value === 0 && (e.value = 10), this.onRollResult({
        rollId: e.config.rollId,
        value: e.value
      });
    r(this, a)._++;
  }
}
v = new WeakMap(), l = new WeakMap(), u = new WeakMap(), a = new WeakMap(), d = new WeakMap(), m = new WeakMap();
export {
  O as default
};
//# sourceMappingURL=world.none.js.map
