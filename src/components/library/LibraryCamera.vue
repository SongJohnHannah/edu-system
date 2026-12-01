<template>
  <button type="button" class="library-button" :class="{ primary }" :disabled="disabled" @click="openCamera">{{ label }}</button>
  <input ref="systemInput" type="file" accept="image/*" capture="environment" hidden @change="pickPhoto" />
  <dialog ref="dialog" class="library-camera" :aria-label="label" @close="stopCamera">
    <h2>{{ label }}</h2>
    <p v-if="error" class="library-error" role="alert">{{ error }}</p>
    <template v-else>
      <div class="library-camera-view">
        <video ref="preview" autoplay muted playsinline @canplay="ready = true" />
        <div v-if="ready" class="library-camera-guide" :class="{ 'library-camera-guide-barcode': barcode }" aria-hidden="true" />
        <span v-else role="status">正在打开摄像头…</span>
      </div>
      <p class="library-camera-hint">{{ barcode ? '将书背条码放在框内，保持清晰。' : '将整张封面放在框内，避开反光。' }}</p>
    </template>
    <div class="library-panel-actions">
      <button type="button" class="library-button" @click="dialog.close()">取消</button>
      <button v-if="error" type="button" class="library-button primary" @click="useSystemCamera">使用系统相机</button>
      <button v-else type="button" class="library-button primary" :disabled="!ready || taking" @click="takePhoto">拍照识别</button>
    </div>
  </dialog>
</template>

<script setup>
import { nextTick, onBeforeUnmount, ref } from 'vue'

defineProps({ label: { type: String, required: true }, disabled: Boolean, primary: Boolean, barcode: Boolean })
const emit = defineEmits(['photo'])
const systemInput = ref(null)
const dialog = ref(null)
const preview = ref(null)
const ready = ref(false)
const taking = ref(false)
const error = ref('')
let stream
let generation = 0

function stopCamera() {
  generation++
  stream?.getTracks().forEach(track => track.stop())
  stream = null
  if (preview.value) preview.value.srcObject = null
  ready.value = false
  taking.value = false
}

async function openCamera() {
  if (!navigator.mediaDevices?.getUserMedia || !dialog.value.showModal) return useSystemCamera()
  stopCamera()
  error.value = ''
  const current = generation
  dialog.value.showModal()
  try {
    const camera = await navigator.mediaDevices.getUserMedia({ audio: false, video: { facingMode: { ideal: 'environment' }, width: { ideal: 1920 } } })
    await nextTick()
    if (current !== generation || !dialog.value?.open) {
      camera.getTracks().forEach(track => track.stop())
      return
    }
    stream = camera
    preview.value.srcObject = camera
  } catch {
    if (current === generation && dialog.value?.open) error.value = '摄像头未能打开。请检查相机权限，或者使用系统相机。'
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

function takePhoto() {
  const video = preview.value
  if (!video?.videoWidth || taking.value) return
  const canvas = document.createElement('canvas')
  const ratio = Math.min(1, 1920 / Math.max(video.videoWidth, video.videoHeight))
  canvas.width = Math.round(video.videoWidth * ratio)
  canvas.height = Math.round(video.videoHeight * ratio)
  canvas.getContext('2d').drawImage(video, 0, 0, canvas.width, canvas.height)
  taking.value = true
  const current = generation
  canvas.toBlob(blob => {
    if (current !== generation || !dialog.value?.open) return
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
</script>
