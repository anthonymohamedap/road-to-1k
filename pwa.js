(function(){
  if ("serviceWorker" in navigator){
    navigator.serviceWorker.register("/service-worker.js", { updateViaCache: "none" }).catch(function(error){
      console.warn("Offline app setup failed.", error);
    });
  }

  var install = document.getElementById("pwa-install");
  if (!install) return;
  var help = document.getElementById("pwa-install-help");
  var standalone = window.matchMedia("(display-mode: standalone)");
  var appleMobile = /iPhone|iPad|iPod/.test(navigator.userAgent) ||
    (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);
  var prompt = null;

  function update(){
    install.hidden = standalone.matches || navigator.standalone === true || (!prompt && !(appleMobile && help));
    if (help && install.hidden) help.hidden = true;
  }

  window.addEventListener("beforeinstallprompt", function(event){
    event.preventDefault();
    prompt = event;
    if (help) help.hidden = true;
    update();
  });
  install.addEventListener("click", async function(){
    if (!prompt){
      if (help) help.hidden = !help.hidden;
      return;
    }
    var current = prompt;
    prompt = null;
    install.disabled = true;
    try {
      await current.prompt();
      await current.userChoice;
    } catch (error) {
      console.warn("The install prompt could not be opened.", error);
    } finally {
      install.disabled = false;
      update();
    }
  });
  window.addEventListener("appinstalled", function(){
    prompt = null;
    update();
  });
  if (standalone.addEventListener) standalone.addEventListener("change", update);
  update();
})();
