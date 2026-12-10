// StarRise example WAM 2.0 plugin — a simple gain/trim with a GUI.
// It follows the shape the StarRise WAM host loads: a default export with
// createInstance(audioContext, groupId) returning { audioNode, createGui,
// destroy }. Real third-party WAM plugins (built on @webaudiomodules/sdk
// v2) plug into StarRise the same way: paste the plugin's module URL in
// the Plugins tab. Native VST/AU plugins cannot run in a browser; WAM is
// the web equivalent.
const StarRiseExampleGain = {
  name: "StarRise Example Gain",
  descriptor: { name: "StarRise Example Gain", vendor: "Fam Entertainment LLC", version: "1.0.0" },
  async createInstance(audioContext) {
    const node = audioContext.createGain();
    node.gain.value = 1;
    return {
      audioNode: node,
      async createGui() {
        if (typeof document === "undefined") return null;
        const root = document.createElement("div");
        root.className = "wam-gui";
        const label = document.createElement("label");
        label.textContent = "Example Gain (dB) ";
        const slider = document.createElement("input");
        slider.type = "range";
        slider.min = "-24";
        slider.max = "24";
        slider.step = "0.5";
        slider.value = "0";
        const readout = document.createElement("span");
        readout.textContent = "0 dB";
        slider.addEventListener("input", () => {
          const db = Number(slider.value) || 0;
          node.gain.value = Math.pow(10, db / 20);
          readout.textContent = db + " dB";
        });
        label.appendChild(slider);
        label.appendChild(readout);
        root.appendChild(label);
        return root;
      },
      destroy() {
        try { node.disconnect(); } catch (e) { /* already disconnected */ }
      }
    };
  }
};
export default StarRiseExampleGain;
