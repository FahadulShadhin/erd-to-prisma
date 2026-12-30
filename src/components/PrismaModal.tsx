import { useState } from 'react'
import copyIcon from '../assets/copy.svg'
import downloadIcon from '../assets/download.svg'
import closeIcon from '../assets/cross.svg'
// import codeIcon from '../assets/code1.svg'
import TemplateModal from './TemplateModal'

interface Props {
  open: boolean
  schema: string
  rawSql?: string
  sqlAlchemyModels?: string
  onClose: () => void
}

type SchemaTab = 'prisma' | 'sql' | 'sqlalchemy'

const schemaTabs: { id: SchemaTab; label: string; fileName: string }[] = [
  { id: 'prisma', label: 'Prisma', fileName: 'schema.prisma' },
  { id: 'sql', label: 'SQL', fileName: 'schema.sql' },
  { id: 'sqlalchemy', label: 'SQLAlchemy', fileName: 'models.py' },
]

export default function PrismaModal({ open, schema, rawSql, sqlAlchemyModels, onClose }: Props) {
  const [templateOpen, setTemplateOpen] = useState(false)
  const [activeTab, setActiveTab] = useState<SchemaTab>('prisma')

  if (!open) return null

  const activeTabConfig = schemaTabs.find((tab) => tab.id === activeTab) ?? schemaTabs[0]
  const activeContent = activeTab === 'sql'
    ? (rawSql ?? '')
    : activeTab === 'sqlalchemy'
      ? (sqlAlchemyModels ?? '')
      : schema
  const fileName = activeTabConfig.fileName

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(activeContent)
      // optional: show feedback
    } catch (err) {
      console.error('Copy failed', err)
    }
  }

  const handleDownload = () => {
    const blob = new Blob([activeContent], { type: 'text/plain;charset=utf-8' })
    const url = URL.createObjectURL(blob)
    const a = document.createElement('a')
    a.href = url
    a.download = fileName
    document.body.appendChild(a)
    a.click()
    a.remove()
    URL.revokeObjectURL(url)
  }

  return (
    <div className="prisma-modal-overlay" role="dialog" aria-modal="true">
      <div className="prisma-modal">
        <div className="prisma-modal-header">
          <div className="prisma-modal-title">{fileName}</div>
          <div className="prisma-modal-actions">
            <button
              className="btn icon-btn"
              onClick={handleCopy}
              aria-label={`Copy ${fileName} to clipboard`}
              title="Copy"
            >
              <img src={copyIcon} alt="Copy" />
            </button>

            <button
              className="btn icon-btn"
              onClick={handleDownload}
              aria-label={`Download ${fileName}`}
              title="Download"
            >
              <img src={downloadIcon} alt="Download" />
            </button>

            {/* <button
              className="btn icon-btn"
              onClick={() => setTemplateOpen(true)}
              aria-label="Open template modal"
              title="Template"
            >
              <img src={codeIcon} alt="Generate Template" />
            </button> */}

            <button
              className="btn icon-btn"
              onClick={onClose}
              aria-label="Close modal"
              title="Close"
            >
              <img src={closeIcon} alt="Close" />
            </button>
          </div>
        </div>
        <div className="prisma-modal-body">
          <div className="prisma-modal-tabs">
            {schemaTabs.map((tab) => (
              <button
                key={tab.id}
                type="button"
                className={`btn${activeTab === tab.id ? ' primary' : ''}`}
                onClick={() => setActiveTab(tab.id)}
              >
                {tab.label}
              </button>
            ))}
          </div>
          <pre className="prisma-schema-textarea" tabIndex={0}>{activeContent}</pre>
        </div>
      </div>
      <TemplateModal open={templateOpen} schema={schema} onClose={() => setTemplateOpen(false)} />
    </div>
  )
}
