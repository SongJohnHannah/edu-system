<template>
  <button type="button" class="library-button" :class="{ primary }" :disabled="disabled" @click="openCamera(true)">{{ label }}</button>
  <input ref="systemInput" type="file" accept="image/*" capture="environment" hidden @change="pickPhoto" />
  <dialog ref="dialog" class="library-camera" :aria-label="label" @close="stopCamera">
    <h2>{{ label }}</h2>
    <p v-if="error" class="library-error" role="alert">{{ error }}</p>
    <template v-else>
      <div class="library-camera-view" :class="{ 'library-camera-view-barcode': barcode }">
        <video ref="preview" autoplay muted playsinline @canplay="cameraReady" />
        <div v-if="ready" ref="guide" class="library-camera-guide" :class="{ 'library-camera-guide-barcode': barcode }" aria-hidden="true" />
        <span v-else role="status">正在打开摄像头…</span>
      </div>
      <p class="library-camera-hint">{{ barcode ? '对准书背条码，识别后自动查找。' : '将整张封面放在框内，拍照后自动识别书名。' }}</p>
    </template>
    <div class="library-panel-actions">
      <button type="button" class="library-button" @click="dialog.close()">取消</button>
      <button v-if="error" type="button" class="library-button primary" @click="useSystemCamera">使用系统相机</button>
      <button v-else-if="!barcode" type="button" class="library-button primary" :disabled="!ready || taking" @click="takePhoto">拍照识别</button>
    </div>
  </dialog>
</template>

<script setup>
import { nextTick, onBeforeUnmount, ref } from 'vue'
import { normalizeIsbn } from '../../../shared/isbn.js'
import { createIsbnReader } from './isbnReader.js'

const props = defineProps({ label: { type: String, required: true }, disabled: Boolean, primary: Boolean, barcode: Boolean })
const emit = defineEmits(['photo', 'isbn'])
const systemInput = ref(null)
const dialog = ref(null)
const preview = ref(null)
const guide = ref(null)
const ready = ref(false)
const taking = ref(false)
const error = ref('')
let stream
let generation = 0
let scanTimer

function stopCamera() {
  generation++
  clearTimeout(scanTimer)
  stream?.getTracks().forEach(track => track.stop())
  stream = null
  if (preview.value) preview.value.srcObject = null
  ready.value = false
  taking.value = false
}

function isOpen(current) {
  return current === generation && dialog.value?.open
}

async function openCamera(interactive = false) {
  if (props.disabled || dialog.value?.open) return
  const hasDialog = typeof dialog.value?.showModal === 'function'
  if (!hasDialog) {
    if (interactive) useSystemCamera()
    return
  }
  if (!navigator.mediaDevices?.getUserMedia && interactive) return useSystemCamera()
  stopCamera()
  error.value = ''
  const current = generation
  dialog.value.showModal()
  if (!navigator.mediaDevices?.getUserMedia) {
    error.value = '请使用系统相机继续拍照。'
    return
  }
  try {
    const camera = await navigator.mediaDevices.getUserMedia({ audio: false, video: { facingMode: { ideal: 'environment' }, width: { ideal: 1920 } } })
    await nextTick()
    if (!isOpen(current)) {
      camera.getTracks().forEach(track => track.stop())
      return
    }
    stream = camera
    preview.value.srcObject = camera
  } catch {
    if (isOpen(current)) error.value = '摄像头未能打开。请检查相机权限，或者使用系统相机。'
  }
}

function useSystemCamera() {
  if (dialog.value?.open) dialog.value.close()
  systemInput.value.click()
}

function pickPhoto(event) {
  const file = event.target.files[0]
  event.target.value = ''
  if (file) emit('photo', file)
}

// Map the screen guide back to source pixels using the same centered crop as object-fit: cover.
function drawGuide(context, maxEdge) {
  const video = preview.value
  if (!video?.videoWidth || video.readyState < 2 || !guide.value) return false
  const viewport = video.getBoundingClientRect()
  const region = guide.value.getBoundingClientRect()
  if (!viewport.width || !viewport.height || !region.width || !region.height) return false
  const scale = Math.max(viewport.width / video.videoWidth, viewport.height / video.videoHeight)
  const width = region.width / scale
  const height = region.height / scale
  const x = (video.videoWidth - viewport.width / scale) / 2 + (region.left - viewport.left) / scale
  const y = (video.videoHeight - viewport.height / scale) / 2 + (region.top - viewport.top) / scale
  const ratio = Math.min(1, maxEdge / Math.max(width, height))
  const { canvas } = context
  const outputWidth = Math.max(1, Math.round(width * ratio))
  const outputHeight = Math.max(1, Math.round(height * ratio))
  if (canvas.width !== outputWidth || canvas.height !== outputHeight) {
    canvas.width = outputWidth
    canvas.height = outputHeight
  }
  context.drawImage(video, x, y, width, height, 0, 0, outputWidth, outputHeight)
  return true
}

function scanFailed(current) {
  if (!isOpen(current)) return
  stopCamera()
  error.value = '实时条码识别未能启动，请使用系统相机拍摄条码。'
}

async function cameraReady() {
  if (ready.value || !dialog.value?.open || !stream) return
  ready.value = true
  if (!props.barcode) return
  const current = generation
  try {
    const reader = await createIsbnReader()
    const context = document.createElement('canvas').getContext('2d', { willReadFrequently: true })
    function scanFrame() {
      if (!isOpen(current)) return
      try {
        const isbn = drawGuide(context, 960) && normalizeIsbn(reader.fromFrame(context))
        if (isbn) {
          dialog.value.close()
          stopCamera()
          emit('isbn', isbn)
          return
        }
        scanTimer = setTimeout(scanFrame, 180)
      } catch { scanFailed(current) }
    }
    scanFrame()
  } catch { scanFailed(current) }
}

function takePhoto() {
  if (taking.value) return
  const canvas = document.createElement('canvas')
  if (!drawGuide(canvas.getContext('2d'), 1920)) return
  taking.value = true
  const current = generation
  canvas.toBlob(blob => {
    if (!isOpen(current)) return
    if (!blob) {
      stopCamera()
      error.value = '这张照片未能保存，请使用系统相机重拍。'
      return
    }
    dialog.value.close()
    stopCamera()
    emit('photo', new File([blob], 'camera.jpg', { type: 'image/jpeg' }))
  }, 'image/jpeg', 0.94)
}

onBeforeUnmount(stopCamera)
defineExpose({ openCamera })
</script>
