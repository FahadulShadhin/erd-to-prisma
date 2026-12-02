import { lazy, Suspense, useEffect, useRef, useState, type FormEvent, type KeyboardEvent } from 'react'
import type {
  AIConversationMessage,
  AIGeneratedDiagram,
  AIDiagramGenerationResult,
  AIGenerationIntent,
  AIQualityFinding,
  AIStreamStage,
} from '../types'
import { generateAIResponse } from '../services/ai-api'
import { validatePrismaSchema } from '../services/prisma-validation-api'
import { generatePrismaSchemaFromAIDiagram } from '../utils/aiDiagram'
import closeIcon from '../assets/cross.svg'
import plusIcon from '../assets/plus.svg'
import robotIcon from '../assets/robot.svg'
import sendIcon from '../assets/send.svg'
import ChatMessageIcon from './ChatMessageIcon'

const ReactMarkdown = lazy(() => import('react-markdown'))

const progressStages = ['Thinking', 'Reasoning', 'Generating', 'Validating'] as const

const promptExamples = [
  'Create a school ERD with students, teachers, courses, and enrollments.',
  'Suggest improvements to this diagram without changing it.',
  'Add an email field to the user table and make it unique.',
  'Delete the teacher table and its relationships.',
]

const minComposerHeight = 72

function getMaxComposerHeight(panel: HTMLElement | null): number {
  const panelHeight = panel?.clientHeight ?? window.innerHeight
  return Math.max(minComposerHeight, Math.min(window.innerHeight * 0.6, panelHeight - 180))
}

type ChatEntry = AIConversationMessage & {
  id: string
  tone?: 'error'
  explanationSteps?: string[]
  suggestions?: string[]
  qualityFindings?: AIQualityFinding[]
}

type Props = {
  open: boolean
  width: number
  currentDiagram: AIGeneratedDiagram
  onClose: () => void
  onApplyGeneratedDiagram: (
    diagram: AIGeneratedDiagram,
    intent: AIGenerationIntent,
    removeTables: string[],
  ) => string | null
}

export default function AIChatPanel({
  open,
  width,
  currentDiagram,
  onClose,
  onApplyGeneratedDiagram,
}: Props) {
  const [messages, setMessages] = useState<ChatEntry[]>([])
  const [draft, setDraft] = useState('')
  const [composerHeight, setComposerHeight] = useState<number | null>(null)
  const [loading, setLoading] = useState(false)
  const [streamStage, setStreamStage] = useState<AIStreamStage>('thinking')
  const [pendingReplacement, setPendingReplacement] = useState<AIDiagramGenerationResult | null>(null)
  const panelRef = useRef<HTMLElement | null>(null)
  const textareaRef = useRef<HTMLTextAreaElement | null>(null)
  const composerResizeStartRef = useRef<{ pointerY: number; height: number } | null>(null)
  const requestRef = useRef<AbortController | null>(null)
  const messagesEndRef = useRef<HTMLDivElement | null>(null)

  useEffect(() => () => requestRef.current?.abort(), [])
  useEffect(() => {
    messagesEndRef.current?.scrollIntoView({ behavior: 'smooth', block: 'end' })
  }, [loading, messages, pendingReplacement])

  const addMessage = (
    message: AIConversationMessage,
    tone?: ChatEntry['tone'],
    explanationSteps?: string[],
    suggestions?: string[],
    qualityFindings?: AIQualityFinding[],
  ) => {
    setMessages((currentMessages) => [
      ...currentMessages,
      { ...message, tone, explanationSteps, suggestions, qualityFindings, id: crypto.randomUUID() },
    ])
  }

  const close = () => onClose()

  const applyResult = (
    result: AIDiagramGenerationResult,
    intent: AIGenerationIntent = result.intent,
    includeMessage = true,
  ) => {
    const applyError = onApplyGeneratedDiagram(
      result.diagram,
      intent,
      intent === 'replace' ? [] : result.removeTables,
    )
    if (applyError) {
      addMessage({ role: 'assistant', content: applyError }, 'error')
      setPendingReplacement(null)
      return
    }
    if (includeMessage) {
      addMessage(
        { role: 'assistant', content: result.message },
        undefined,
        result.explanationSteps,
        undefined,
        result.qualityFindings,
      )
    }
    setPendingReplacement(null)
  }

  const sendMessage = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    const content = draft.trim()
    if (content.length < 10 || loading || pendingReplacement) return

    const history = messages
      .filter(({ tone }) => tone !== 'error')
      .slice(-12)
      .map(({ role, content: messageContent, suggestions }) => ({
        role,
        content: suggestions?.length
          ? `${messageContent}\n${suggestions.map((suggestion) => `- ${suggestion}`).join('\n')}`
          : messageContent,
      }))
    setDraft('')
    setStreamStage('thinking')
    addMessage({ role: 'user', content })
    setLoading(true)
    const controller = new AbortController()
    requestRef.current = controller
    try {
      const result = await generateAIResponse(
        content,
        currentDiagram,
        history,
        controller.signal,
        setStreamStage,
      )
      if (controller.signal.aborted) return
      if (result.intent === 'conversation') {
        addMessage(
          { role: 'assistant', content: result.message },
          undefined,
          undefined,
          result.suggestions,
          result.qualityFindings,
        )
        return
      }
      setStreamStage('validating')
      const schemaValidation = await validatePrismaSchema(
        generatePrismaSchemaFromAIDiagram(result.diagram),
        controller.signal,
      )
      if (controller.signal.aborted) return
      if (!schemaValidation.valid) {
        throw new Error(`Generated Prisma schema did not validate:\n${schemaValidation.errors.join('\n')}`)
      }
      const hasCurrentDiagram = (
        currentDiagram.tables.length > 0
        || currentDiagram.relations.length > 0
        || currentDiagram.enums.length > 0
      )
      if (result.intent === 'replace' && hasCurrentDiagram) {
        addMessage(
          { role: 'assistant', content: result.message },
          undefined,
          result.explanationSteps,
          undefined,
          result.qualityFindings,
        )
        setPendingReplacement(result)
        return
      }
      applyResult(result)
    } catch (error) {
      if (!controller.signal.aborted) {
        addMessage({
          role: 'assistant',
          content: error instanceof Error ? error.message : 'Unable to complete that request.',
        }, 'error')
      }
    } finally {
      if (requestRef.current === controller) {
        requestRef.current = null
        setLoading(false)
      }
    }
  }

  const handleComposerKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) {
      event.preventDefault()
      event.currentTarget.form?.requestSubmit()
    }
  }

  const updateComposerHeight = (height: number) => {
    setComposerHeight(Math.max(minComposerHeight, Math.min(getMaxComposerHeight(panelRef.current), height)))
  }

  const handleComposerResizePointerDown = (event: React.PointerEvent<HTMLButtonElement>) => {
    if (event.button !== 0 || !textareaRef.current) return

    event.preventDefault()
    event.currentTarget.setPointerCapture(event.pointerId)
    composerResizeStartRef.current = {
      pointerY: event.clientY,
      height: textareaRef.current.getBoundingClientRect().height,
    }
  }

  const handleComposerResizePointerMove = (event: React.PointerEvent<HTMLButtonElement>) => {
    const resizeStart = composerResizeStartRef.current
    if (!resizeStart) return
    updateComposerHeight(resizeStart.height + resizeStart.pointerY - event.clientY)
  }

  const handleComposerResizeKeyDown = (event: KeyboardEvent<HTMLButtonElement>) => {
    if (!['ArrowUp', 'ArrowDown', 'Home', 'End'].includes(event.key)) return

    event.preventDefault()
    const currentHeight = textareaRef.current?.getBoundingClientRect().height ?? minComposerHeight
    const maxHeight = getMaxComposerHeight(panelRef.current)
    const step = event.shiftKey ? 80 : 24
    const nextHeight = event.key === 'Home'
      ? minComposerHeight
      : event.key === 'End'
        ? maxHeight
        : currentHeight + (event.key === 'ArrowUp' ? step : -step)
    updateComposerHeight(nextHeight)
  }

  const activeProgressIndex = progressStages.findIndex(
    (stage) => stage.toLowerCase() === streamStage,
  )

  return (
    <aside
      ref={panelRef}
      className={`ai-chat-panel${open ? ' is-open' : ''}`}
      style={{ width, flexBasis: width }}
      aria-hidden={!open}
      aria-label="Chat"
    >
      <header className="ai-chat-header">
        <div className="ai-chat-title">
          <ChatMessageIcon className="ai-chat-mark" />
          <h2>Chat</h2>
        </div>
        <div className="ai-chat-header-actions">
          <button
            type="button"
            className="ai-chat-icon-button"
            aria-label="Start a new chat"
            disabled={loading || !!pendingReplacement}
            onClick={() => {
              setMessages([])
              setDraft('')
            }}
          >
            <img src={plusIcon} alt="" aria-hidden="true" />
          </button>
          <button
            type="button"
            className="ai-chat-icon-button"
            aria-label="Close Chat"
            onClick={close}
          >
            <img src={closeIcon} alt="" aria-hidden="true" />
          </button>
        </div>
      </header>

      <div className="ai-chat-messages" aria-live="polite">
        {messages.length === 0 && (
          <div className="ai-chat-welcome">
            <h3>What would you like to work on?</h3>
            <p>I can discuss your ERD, suggest improvements, plan changes, or create and update it.</p>
            <div className="ai-chat-suggestions">
              {promptExamples.map((example) => (
                <button key={example} type="button" onClick={() => setDraft(example)}>
                  {example}
                </button>
              ))}
            </div>
          </div>
        )}
        {messages.map((message) => (
          <div
            key={message.id}
            className={`ai-chat-message ai-chat-message-${message.role}${message.tone ? ` is-${message.tone}` : ''}`}
          >
            <div className="ai-chat-message-body">
              {message.role === 'assistant' && (
                <img className="ai-chat-message-icon" src={robotIcon} alt="" aria-hidden="true" />
              )}
              <div className="ai-chat-message-content">
                {message.role === 'assistant' && !message.tone ? (
                  <Suspense fallback={<p>{message.content}</p>}>
                    <div className="ai-chat-markdown">
                      <ReactMarkdown>{message.content}</ReactMarkdown>
                    </div>
                  </Suspense>
                ) : (
                  <p>{message.content}</p>
                )}
                {message.suggestions && message.suggestions.length > 0 && (
                  <ul className="ai-chat-message-suggestions" aria-label="Suggestions">
                    {message.suggestions.map((suggestion, index) => (
                      <li key={`${index}-${suggestion}`}>{suggestion}</li>
                    ))}
                  </ul>
                )}
                {message.explanationSteps && message.explanationSteps.length > 0 && (
                  <section className="ai-chat-explanation" aria-label="Why this change">
                    <strong>Summary:</strong>
                    <ol>
                      {message.explanationSteps.map((step, index) => (
                        <li key={`${index}-${step}`}>{step}</li>
                      ))}
                    </ol>
                  </section>
                )}
                {message.qualityFindings && message.qualityFindings.length > 0 && (
                  <section className="ai-chat-quality" aria-label="ERD quality checks">
                    <strong>ERD checks</strong>
                    <ul>
                      {message.qualityFindings.map((finding, index) => (
                        <li key={`${finding.code}-${index}`} className={`is-${finding.severity}`}>
                          {finding.message}
                        </li>
                      ))}
                    </ul>
                  </section>
                )}
              </div>
            </div>
          </div>
        ))}
        {loading && (
          <div className="ai-chat-progress" role="status" aria-live="polite">
            <span className="ai-chat-progress-spinner" aria-hidden="true" />
            <div className="ai-chat-progress-copy">
              <p>{streamStage === 'thinking'
                  ? 'Thinking…'
                  : streamStage === 'generating'
                    ? 'Generating response…'
                    : streamStage === 'validating'
                      ? 'Validating Prisma schema…'
                      : 'Reasoning…'}
              </p>
              <div className="ai-chat-progress-stages" aria-hidden="true">
                {progressStages.map((stage, index) => (
                  <span
                    key={stage}
                    className={index === activeProgressIndex ? 'is-active' : ''}
                  >
                    {stage}
                  </span>
                ))}
              </div>
            </div>
          </div>
        )}
        {pendingReplacement && (
          <section className="ai-chat-replacement" aria-label="Confirm diagram replacement">
            <p>{pendingReplacement.message}</p>
            <p>This will replace the current diagram and remove its existing tables, relations, and enums.</p>
            <div className="ai-chat-replacement-actions">
              <button
                type="button"
                className="btn secondary"
                onClick={() => {
                  setPendingReplacement(null)
                  addMessage({ role: 'assistant', content: 'Okay, I kept the current diagram unchanged.' })
                }}
              >
                Keep current diagram
              </button>
              <button
                type="button"
                className="btn primary"
                onClick={() => applyResult(pendingReplacement, 'replace', false)}
              >
                Replace current diagram
              </button>
            </div>
          </section>
        )}
        <div ref={messagesEndRef} />
      </div>

      {messages.length === 0 && !pendingReplacement && (
        <div className="ai-chat-context-hint">The current diagram is included as context.</div>
      )}
      <form className="ai-chat-composer" onSubmit={(event) => void sendMessage(event)}>
        <div className="ai-chat-textarea-wrap">
          <button
            type="button"
            className="ai-chat-resize-handle"
            aria-label="Resize message input"
            aria-keyshortcuts="ArrowUp ArrowDown Home End"
            title="Drag upward to expand, or use the arrow keys"
            onPointerDown={handleComposerResizePointerDown}
            onPointerMove={handleComposerResizePointerMove}
            onPointerUp={() => {
              composerResizeStartRef.current = null
            }}
            onPointerCancel={() => {
              composerResizeStartRef.current = null
            }}
            onLostPointerCapture={() => {
              composerResizeStartRef.current = null
            }}
            onKeyDown={handleComposerResizeKeyDown}
          >
            <svg aria-hidden="true" viewBox="0 0 24 12">
              <path d="M7 4h10M7 8h10" />
            </svg>
          </button>
          <textarea
            ref={textareaRef}
            aria-label="Message AI"
            rows={3}
            maxLength={4000}
            placeholder="Ask a question, plan improvements, or describe an ERD change..."
            value={draft}
            disabled={loading || !!pendingReplacement}
            style={composerHeight === null ? undefined : { height: `${composerHeight}px` }}
            onChange={(event) => setDraft(event.target.value)}
            onKeyDown={handleComposerKeyDown}
          />
        </div>
        <div className="ai-chat-composer-footer">
          <span>Enter to send · Shift+Enter for a new line</span>
          <button
            type="submit"
            className="btn primary ai-chat-send-button"
            aria-label="Send message"
            title="Send message"
            disabled={loading || !!pendingReplacement || draft.trim().length < 10}
          >
            <img src={sendIcon} alt="" aria-hidden="true" />
          </button>
        </div>
      </form>
    </aside>
  )
}
