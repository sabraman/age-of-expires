"use client"

import { useEffect, useRef, useState, type RefObject } from "react"
import { CalendarIcon } from "lucide-react"

import { Button } from "@/components/ui/button"
import {
  InputGroup,
  InputGroupAddon,
  InputGroupInput,
} from "@/components/ui/input-group"
import { formatDate, parseAnyDateToISO } from "@/lib/dates"
import { cn } from "@/lib/utils"

/**
 * Avoid emitting 2020-XX-XX mid-typing when the user has just typed "20" on
 * their way to a 4-digit year like "06.2028" or "06.02.2028". On blur,
 * `parseAnyDateToISO` still resolves "06.20" if that was genuinely intended.
 */
function isTypingFourDigitYearPrefix(raw: string): boolean {
  const trimmed = raw.trim()
  return (
    /^\d{1,2}[.,/\s-]+20$/.test(trimmed) ||
    /^\d{1,2}[.,/\s-]+\d{1,2}[.,/\s-]+20$/.test(trimmed)
  )
}

export function DateInput({
  value,
  onChange,
  placeholder = "ДД.ММ.ГГ",
  className,
  ariaLabel,
  autoFocus,
  inputRef,
  size = "default",
  invalid = false,
}: {
  value: string
  onChange: (iso: string) => void
  placeholder?: string
  className?: string
  ariaLabel?: string
  autoFocus?: boolean
  inputRef?: RefObject<HTMLInputElement | null>
  size?: "sm" | "default" | "lg"
  invalid?: boolean
}) {
  const [text, setText] = useState(() => (value ? formatDate(value) : ""))
  const [blurInvalid, setBlurInvalid] = useState(false)
  const hiddenDateRef = useRef<HTMLInputElement>(null)
  const isFocusedRef = useRef(false)
  const lastEmittedRef = useRef<string | null>(null)

  useEffect(() => {
    if (value !== lastEmittedRef.current) {
      lastEmittedRef.current = value
      setText(value ? formatDate(value) : "")
      setBlurInvalid(false)
    } else if (!isFocusedRef.current) {
      setText(value ? formatDate(value) : "")
    }
  }, [value])

  function emit(iso: string) {
    lastEmittedRef.current = iso
    onChange(iso)
  }

  function handleTextChange(raw: string) {
    setText(raw)
    setBlurInvalid(false)
    if (isTypingFourDigitYearPrefix(raw)) {
      emit("")
      return
    }
    const iso = parseAnyDateToISO(raw)
    emit(iso ?? "")
  }

  function handleBlur() {
    isFocusedRef.current = false
    const iso = parseAnyDateToISO(text)
    if (iso) {
      setBlurInvalid(false)
      setText(formatDate(iso))
      emit(iso)
    } else if (!text.trim()) {
      setBlurInvalid(false)
      setText("")
      emit("")
    } else {
      setBlurInvalid(true)
    }
  }

  return (
    <InputGroup className={cn("bg-card", className)}>
      <InputGroupInput
        ref={inputRef}
        type="text"
        inputMode="numeric"
        enterKeyHint="done"
        size={size}
        value={text}
        autoFocus={autoFocus}
        aria-invalid={invalid || blurInvalid || undefined}
        onFocus={() => {
          isFocusedRef.current = true
        }}
        onChange={(e) => handleTextChange(e.target.value)}
        onBlur={handleBlur}
        placeholder={placeholder}
        aria-label={ariaLabel}
        className="tabular-nums"
      />
      <InputGroupAddon align="inline-end">
        <Button
          size="icon-xs"
          variant="ghost"
          tabIndex={-1}
          title="Выбрать в календаре"
          aria-label="Выбрать дату в календаре"
          onClick={() => {
            if (hiddenDateRef.current?.showPicker) {
              hiddenDateRef.current.showPicker()
            } else {
              hiddenDateRef.current?.focus()
            }
          }}
        >
          <CalendarIcon />
        </Button>
      </InputGroupAddon>
      <input
        ref={hiddenDateRef}
        type="date"
        tabIndex={-1}
        value={parseAnyDateToISO(value) ?? ""}
        onChange={(e) => {
          const val = e.target.value
          if (val) {
            setBlurInvalid(false)
            setText(formatDate(val))
            emit(val)
          }
        }}
        className="sr-only"
        aria-hidden="true"
      />
    </InputGroup>
  )
}
