// Redesign preview switch. Runs in <head> before first paint so a look never flashes.
// ?look=ivory|dusk|daylight picks a look for this browser tab; ?look=current goes back.
(function () {
  var looks = ['ivory', 'dusk', 'daylight'];
  try {
    var q = new URLSearchParams(location.search).get('look');
    if (q === 'current' || q === 'off') sessionStorage.removeItem('op-look');
    else if (looks.indexOf(q) > -1) sessionStorage.setItem('op-look', q);
    var look = sessionStorage.getItem('op-look');
    if (looks.indexOf(look) > -1) document.documentElement.setAttribute('data-look', look);
  } catch (e) { /* storage blocked: stay on the current design */ }
})();
