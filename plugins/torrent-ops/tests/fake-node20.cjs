// Preload for launcher-node.sh: a real node that reports itself as v20.0.0.
Object.defineProperty(process.versions, "node", { value: "20.0.0", configurable: true });
