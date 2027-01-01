// Same preview bridge. Lets the Same editor show runtime errors and the
// current URL of this app while it runs inside the editor's preview frame.
// It does nothing when the app is not embedded, so it is safe to deploy.
(function () {
  if (window.parent === window) return;

  function post(message) {
    try {
      message.source = "same-preview";
      window.parent.postMessage(message, "*");
    } catch (_) {}
  }

  function describe(value) {
    try {
      if (value instanceof Error) return value.message;
      if (typeof value === "string") return value;
      return JSON.stringify(value);
    } catch (_) {
      return String(value);
    }
  }

  window.addEventListener("error", function (event) {
    post({
      type: "error",
      message: event.message || "Script error",
      stack: event.error && event.error.stack,
      filename: event.filename,
      line: event.lineno,
      column: event.colno,
    });
  });

  window.addEventListener("unhandledrejection", function (event) {
    var reason = event.reason;
    post({
      type: "error",
      message: "Unhandled promise rejection: " + describe(reason),
      stack: reason && reason.stack,
    });
  });

  var originalConsoleError = console.error;
  console.error = function () {
    var args = Array.prototype.slice.call(arguments);
    post({
      type: "console-error",
      message: args.map(describe).join(" ").slice(0, 4000),
    });
    return originalConsoleError.apply(console, args);
  };

  function notifyLocation() {
    post({ type: "location", url: location.href, title: document.title });
  }

  ["pushState", "replaceState"].forEach(function (name) {
    var original = history[name];
    history[name] = function () {
      var result = original.apply(this, arguments);
      notifyLocation();
      return result;
    };
  });
  window.addEventListener("popstate", notifyLocation);
  window.addEventListener("load", function () {
    notifyLocation();
    post({ type: "ready" });
    loadReactGrab(0);
  });

  // React Grab copies an element's component and source location for the
  // agent. It reads fibers from the DOM, so it can load after React mounts,
  // and only React apps get it.
  function hasReactRoot() {
    var nodes = [document, document.body].concat(
      Array.prototype.slice.call(
        (document.body && document.body.children) || [],
      ),
    );
    return nodes.some(function (node) {
      return (
        node &&
        Object.keys(node).some(function (key) {
          return (
            key.indexOf("__reactContainer$") === 0 ||
            key.indexOf("__reactFiber$") === 0
          );
        })
      );
    });
  }

  function loadReactGrab(attempt) {
    if (window.__REACT_GRAB__) return connectReactGrab();
    if (document.getElementById("same-react-grab")) return;
    if (!hasReactRoot()) {
      if (attempt < 5) setTimeout(loadReactGrab, 1000, attempt + 1);
      return;
    }
    var script = document.createElement("script");
    script.id = "same-react-grab";
    script.src = "https://unpkg.com/react-grab@0.2/dist/index.global.js";
    script.crossOrigin = "anonymous";
    script.onload = connectReactGrab;
    document.head.appendChild(script);
  }

  // Visual edit: the editor's icon turns React Grab on, and the element the
  // user picks goes back to the editor's chat input.
  function connectReactGrab() {
    var api = window.__REACT_GRAB__;
    if (!api) return;
    api.registerPlugin({
      name: "same-editor",
      hooks: {
        onCopySuccess: function (_elements, content) {
          post({ type: "grab", content: String(content).slice(0, 8000) });
        },
      },
    });
    post({ type: "grab-ready" });
  }

  window.addEventListener("message", function (event) {
    var data = event.data;
    if (!data || data.source !== "same-editor") return;
    if (data.type === "back") history.back();
    else if (data.type === "forward") history.forward();
    else if (data.type === "reload") location.reload();
    else if (data.type === "grab" && window.__REACT_GRAB__)
      window.__REACT_GRAB__.activate();
  });
})();
