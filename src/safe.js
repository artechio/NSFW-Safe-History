// Panic's built-in safe page: just the time and date.
function tick() {
    const now = new Date();
    document.getElementById('time').textContent = now.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
    document.getElementById('date').textContent = now.toLocaleDateString([], { weekday: 'long', month: 'long', day: 'numeric' });
}

tick();
setInterval(tick, 10000);
