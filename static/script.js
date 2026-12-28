'use strict';

// Frontend and prediction API are served by the same FastAPI server.
const API_URL = '/predict';
const REQUEST_TIMEOUT_MS = 45000;
const form = document.querySelector('#prediction-form');
const panels = [...document.querySelectorAll('.form-step')];
const steps = [...document.querySelectorAll('.steps li')];
const backButton = document.querySelector('#back-button');
const nextButton = document.querySelector('#next-button');
const submitButton = document.querySelector('#submit-button');
const errorBox = document.querySelector('#form-error');
const loadingOverlay = document.querySelector('#loading-overlay');
const results = document.querySelector('#results');
const layout = document.querySelector('#assessment-layout');
const reduceMotion = window.matchMedia('(prefers-reduced-motion: reduce)');
const stepLabels = ['THE ESSENTIALS', 'YOUR CONNECTED WORLD', 'YOUR DAILY RHYTHM', 'A MOMENT TO CHECK IN'];
const numericFields = ['age', 'avg_daily_usage_hours', 'daily_unlocks', 'study_hours', 'physical_activity_hours', 'sleep_hours_per_night'];
const textFields = ['gender', 'country', 'academic_level', 'most_used_platform', 'purpose_of_use', 'stress_level'];
let currentStep = 0;
let requestController = null;
let scoreAnimation = null;

function showError(message) {
  errorBox.textContent = message;
  errorBox.hidden = false;
}

function clearError() {
  errorBox.hidden = true;
  errorBox.textContent = '';
}

function showStep(index, focus = true) {
  currentStep = index;
  panels.forEach((panel, i) => { panel.hidden = i !== index; });
  steps.forEach((step, i) => {
    step.classList.toggle('active', i === index);
    step.classList.toggle('complete', i < index);
    step.querySelector('.step-check').textContent = i < index ? '✓' : '';
    if (i === index) step.setAttribute('aria-current', 'step');
    else step.removeAttribute('aria-current');
  });
  document.querySelector('#step-label').textContent = stepLabels[index];
  document.querySelector('#step-count').textContent = `STEP 0${index + 1} OF 04`;
  document.querySelector('#progress-fill').style.width = `${(index + 1) * 25}%`;
  document.querySelector('.progress-track').setAttribute('aria-valuenow', String(index + 1));
  backButton.disabled = index === 0;
  nextButton.hidden = index === panels.length - 1;
  submitButton.hidden = index !== panels.length - 1;
  clearError();
  if (focus) {
    const legend = panels[index].querySelector('legend');
    legend.tabIndex = -1;
    legend.focus({ preventScroll: true });
  }
}

function validateStep(index) {
  const controls = [...panels[index].querySelectorAll('input:not([type="range"]), select')];
  for (const control of controls) {
    if (control.name === 'country') {
      control.setCustomValidity(control.value.trim() ? '' : 'Please enter your country.');
    }
    if (!control.checkValidity()) {
      showStep(index, false);
      control.setAttribute('aria-invalid', 'true');
      showError(control.validationMessage || 'Please complete all required fields.');
      control.reportValidity();
      control.focus();
      return false;
    }
    control.removeAttribute('aria-invalid');
  }
  return true;
}

function collectPayload() {
  const values = new FormData(form);
  const payload = {};
  numericFields.forEach(name => { payload[name] = Number(values.get(name)); });
  textFields.forEach(name => { payload[name] = String(values.get(name)).trim(); });
  return payload;
}

nextButton.addEventListener('click', () => {
  if (validateStep(currentStep)) showStep(currentStep + 1);
});
backButton.addEventListener('click', () => showStep(currentStep - 1));
form.addEventListener('input', event => {
  const control = event.target;
  control.removeAttribute('aria-invalid');
  if (control.name === 'country') control.setCustomValidity('');
  clearError();
});

// Pair each optional slider with a required numeric input. No guessed answers are submitted.
document.querySelectorAll('.habit-range').forEach(range => {
  const number = document.getElementById(range.dataset.for);
  const paintRange = value => {
    range.style.setProperty('--range-fill', `${Math.min(100, Math.max(0, Number(value) / 24 * 100))}%`);
  };
  range.addEventListener('input', () => {
    number.value = range.value;
    number.removeAttribute('aria-invalid');
    paintRange(range.value);
  });
  number.addEventListener('input', () => {
    range.value = number.value || '0';
    paintRange(number.value);
  });
});

function setLoading(loading) {
  loadingOverlay.hidden = !loading;
  form.setAttribute('aria-busy', String(loading));
  document.querySelectorAll('body > header, body > main, body > footer').forEach(element => {
    element.inert = loading;
  });
  document.body.style.overflow = loading ? 'hidden' : '';
  submitButton.disabled = loading;
  if (loading) {
    document.querySelector('#cancel-button').focus();
  }
}

document.querySelector('#cancel-button').addEventListener('click', () => {
  if (requestController) requestController.abort();
});
loadingOverlay.addEventListener('keydown', event => {
  if (event.key === 'Escape') requestController?.abort();
  if (event.key === 'Tab') {
    event.preventDefault();
    document.querySelector('#cancel-button').focus();
  }
});

function getApiError(body, status) {
  if (Array.isArray(body?.detail)) {
    const details = body.detail.map(item => {
      const name = Array.isArray(item.loc) ? item.loc.filter(part => part !== 'body').join('.') : 'Input';
      return `${name}: ${item.msg || 'Invalid value'}`;
    });
    return `The API could not validate these inputs:\n${details.join('\n')}`;
  }
  if (typeof body?.detail === 'string') return `API error (${status}): ${body.detail.slice(0, 500)}`;
  return `The prediction API returned an error (HTTP ${status}). Check the Uvicorn terminal for the traceback, then try again. Your answers are saved in this form.`;
}

form.addEventListener('submit', async event => {
  event.preventDefault();
  if (requestController) return;
  // Pressing Enter in earlier sections advances to the next section.
  if (currentStep < panels.length - 1) {
    if (validateStep(currentStep)) showStep(currentStep + 1);
    return;
  }
  for (let i = 0; i < panels.length; i++) {
    if (!validateStep(i)) return;
  }
  const payload = collectPayload();
  clearError();
  const controller = new AbortController();
  requestController = controller;
  let timedOut = false;
  let prediction = null;
  const timeoutId = window.setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, REQUEST_TIMEOUT_MS);
  setLoading(true);
  try {
    const response = await fetch(API_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Accept': 'application/json' },
      body: JSON.stringify(payload),
      signal: controller.signal,
    });
    let body;
    try {
      body = await response.json();
    } catch (error) {
      if (controller.signal.aborted) throw error;
      throw new Error(response.ok
        ? 'The API returned an unreadable response. Expected JSON containing predicted_mental_health_score.'
        : `The prediction API returned HTTP ${response.status}. Check the Uvicorn terminal for the error.`);
    }
    if (!response.ok) throw new Error(getApiError(body, response.status));
    if (typeof body?.predicted_mental_health_score !== 'number' || !Number.isFinite(body.predicted_mental_health_score)) {
      throw new Error('The API response is missing a valid numeric predicted_mental_health_score. Check the backend response and try again.');
    }
    prediction = body.predicted_mental_health_score;
  } catch (error) {
    if (controller.signal.aborted) {
      showError(timedOut
        ? 'The API did not respond within 45 seconds. Check that your FastAPI server is running, then try again.'
        : 'Analysis canceled. Your answers are saved here so you can try again.');
    } else if (error instanceof TypeError) {
      showError('Could not connect to the prediction API. Open this site through your running FastAPI server and try again. Start it with uvicorn main:app --reload --port 8000.');
    } else {
      showError(error.message || 'The prediction could not be completed. Please try again.');
    }
  } finally {
    window.clearTimeout(timeoutId);
    requestController = null;
    setLoading(false);
  }
  if (prediction !== null) renderResults(prediction, payload);
  else submitButton.focus({ preventScroll: true });
});

function animateScore(score) {
  const target = document.querySelector('#score-value');
  const finalText = String(score);
  document.querySelector('#score-accessible').textContent = `Predicted mental health score: ${finalText}`;
  if (scoreAnimation) cancelAnimationFrame(scoreAnimation);
  if (reduceMotion.matches) {
    target.textContent = finalText;
    return;
  }
  const start = performance.now();
  const decimals = Math.min(4, finalText.includes('.') ? finalText.split('.')[1].length : 0);
  const frame = now => {
    const fraction = Math.min((now - start) / 1000, 1);
    target.textContent = fraction < 1 ? (score * (1 - Math.pow(1 - fraction, 3))).toFixed(decimals) : finalText;
    if (fraction < 1) scoreAnimation = requestAnimationFrame(frame);
  };
  scoreAnimation = requestAnimationFrame(frame);
}

function renderResults(score, payload) {
  const overview = document.querySelector('#overview-grid');
  overview.replaceChildren();
  const metrics = [
    { label: 'Screen time', icon: '◷', value: payload.avg_daily_usage_hours, unit: 'h / day', max: 24 },
    { label: 'Daily unlocks', icon: '▤', value: payload.daily_unlocks, unit: 'unlocks' },
    { label: 'Study hours', icon: '▱', value: payload.study_hours, unit: 'h / day', max: 24 },
    { label: 'Physical activity', icon: '↗', value: payload.physical_activity_hours, unit: 'h / day', max: 24 },
    { label: 'Sleep duration', icon: '☾', value: payload.sleep_hours_per_night, unit: 'h / night', max: 24 },
    { label: 'Stress level', icon: '≈', value: payload.stress_level, unit: 'self-reported' },
  ];
  metrics.forEach(metric => {
    const card = document.createElement('div');
    card.className = 'metric-card';
    const title = document.createElement('div');
    title.className = 'metric-title';
    const icon = document.createElement('span');
    icon.className = 'metric-icon';
    icon.setAttribute('aria-hidden', 'true');
    icon.textContent = metric.icon;
    title.append(icon, document.createTextNode(metric.label));
    const value = document.createElement('div');
    value.className = 'metric-value';
    const unit = document.createElement('small');
    unit.textContent = metric.unit;
    value.append(document.createTextNode(String(metric.value)), unit);
    card.append(title, value);
    if (metric.max) {
      const bar = document.createElement('div');
      bar.className = 'metric-bar';
      bar.setAttribute('aria-hidden', 'true');
      const fill = document.createElement('span');
      fill.style.setProperty('--metric-width', `${metric.value / metric.max * 100}%`);
      bar.append(fill);
      const note = document.createElement('div');
      note.className = 'metric-note';
      note.textContent = 'Hours shown on a 0–24 scale';
      card.append(bar, note);
    }
    overview.append(card);
  });
  layout.hidden = true;
  results.hidden = false;
  results.classList.remove('is-visible');
  requestAnimationFrame(() => results.classList.add('is-visible'));
  animateScore(score);
  results.focus({ preventScroll: true });
  results.scrollIntoView({ behavior: reduceMotion.matches ? 'instant' : 'smooth', block: 'start' });
}

document.querySelector('#again-button').addEventListener('click', () => {
  if (scoreAnimation) cancelAnimationFrame(scoreAnimation);
  results.hidden = true;
  layout.hidden = false;
  // Retain answers for convenient edits; a new score always requires a new API request.
  showStep(0);
  document.querySelector('#assessment').scrollIntoView({ behavior: reduceMotion.matches ? 'instant' : 'smooth' });
});

// Lightweight decorative neural mesh, with deterministic points and no dependencies.
const mesh = document.querySelector('#neural-mesh');
const svgNS = 'http://www.w3.org/2000/svg';
const points = [];
for (let i = 0; i < 46; i++) {
  const angle = i * 2.399963;
  const radius = Math.sqrt((i + 1) / 46);
  const x = 300 + Math.cos(angle) * radius * 170;
  const y = 287 + Math.sin(angle) * radius * 150;
  points.push([x, y]);
}
points.forEach(([x, y], i) => {
  points.slice(i + 1).forEach(([nx, ny]) => {
    if (Math.hypot(x - nx, y - ny) < 81) {
      const line = document.createElementNS(svgNS, 'line');
      line.setAttribute('x1', x); line.setAttribute('y1', y);
      line.setAttribute('x2', nx); line.setAttribute('y2', ny);
      line.setAttribute('stroke', '#6acde7'); line.setAttribute('stroke-opacity', '.14');
      line.setAttribute('stroke-width', '.6'); mesh.append(line);
    }
  });
  const node = document.createElementNS(svgNS, 'circle');
  node.setAttribute('cx', x); node.setAttribute('cy', y);
  node.setAttribute('r', i % 5 === 0 ? '2.8' : '1.5');
  node.setAttribute('fill', i % 4 === 0 ? '#c6a0ff' : '#a2f4f4');
  node.classList.add('mesh-node');
  node.style.animationDelay = `${-(i % 7) * .45}s`;
  mesh.append(node);
});
const scene = document.querySelector('.brain-scene');
scene.addEventListener('pointermove', event => {
  if (reduceMotion.matches || event.pointerType === 'touch') return;
  const rect = scene.getBoundingClientRect();
  scene.style.setProperty('--px', `${((event.clientX - rect.left) / rect.width - .5) * 12}deg`);
  scene.style.setProperty('--py', `${((event.clientY - rect.top) / rect.height - .5) * -8}deg`);
});
scene.addEventListener('pointerleave', () => {
  scene.style.setProperty('--px', '0deg'); scene.style.setProperty('--py', '0deg');
});
