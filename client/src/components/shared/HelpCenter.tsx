import { Link } from "wouter";
import { HelpCircle, Mail } from "lucide-react";
import { Accordion, AccordionContent, AccordionItem, AccordionTrigger } from "@/components/ui/accordion";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { articlesFor, type HelpBlock, type HelpRole, type HelpSegment } from "@/lib/helpArticles";
import { SUPPORT_EMAIL } from "@/lib/support";

// Q370: the Help area. Static text only: no queries, no user data, no HTML
// strings (bold parts render as <strong>).

function Segments({ parts }: { parts: HelpSegment[] }) {
  return (
    <>
      {parts.map((s, i) => (s.bold ? <strong key={i}>{s.text}</strong> : <span key={i}>{s.text}</span>))}
    </>
  );
}

function Block({ block }: { block: HelpBlock }) {
  if (block.kind === "p") {
    return <p><Segments parts={block.parts} /></p>;
  }
  const items = block.items.map((item, i) => <li key={i}><Segments parts={item} /></li>);
  return block.kind === "ol"
    ? <ol className="list-decimal pl-5 space-y-1">{items}</ol>
    : <ul className="list-disc pl-5 space-y-1">{items}</ul>;
}

export function HelpCenter({ role }: { role: HelpRole }) {
  const articles = articlesFor(role);
  return (
    <Card data-testid="help-center">
      <CardHeader>
        <CardTitle className="flex items-center gap-2">
          <HelpCircle className="w-5 h-5" />
          Help
        </CardTitle>
      </CardHeader>
      <CardContent className="space-y-4">
        <Accordion type="single" collapsible className="w-full">
          {articles.map((a) => (
            <AccordionItem key={a.id} value={a.id} data-testid={`help-article-${a.id}`}>
              <AccordionTrigger className="text-left">{a.title}</AccordionTrigger>
              <AccordionContent className="space-y-2 text-sm text-gray-700">
                {a.body.map((b, i) => <Block key={i} block={b} />)}
              </AccordionContent>
            </AccordionItem>
          ))}
        </Accordion>
        <div className="flex flex-wrap items-center gap-3 pt-2">
          <Button asChild data-testid="button-contact-support">
            <a href={`mailto:${SUPPORT_EMAIL}`}>
              <Mail className="w-4 h-4 mr-2" />
              Contact support
            </a>
          </Button>
          <Link href="/support" className="text-sm text-blue-600 hover:underline" data-testid="link-more-questions">
            More questions
          </Link>
        </div>
      </CardContent>
    </Card>
  );
}
