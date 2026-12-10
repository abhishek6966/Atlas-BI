import { ArrowLeft } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { goBack, useCanGoBack } from "@/lib/navHistory";

/** The one Back button used at the top-left of every page. Hidden when there is nowhere to go back to. */
export function BackButton({ inline = false }: { inline?: boolean }) {
  const can = useCanGoBack();
  if (!can) return null;
  const btn = (
      <Tooltip>
        <TooltipTrigger asChild>
          <Button type="button" size="icon" variant="ghost" className={inline ? "h-8 w-8" : "-ml-2 h-8 w-8"} aria-label="Back" onClick={goBack} data-testid="button-back">
            <ArrowLeft className="h-4 w-4" />
          </Button>
        </TooltipTrigger>
        <TooltipContent>Back (Alt+←)</TooltipContent>
      </Tooltip>
  );
  return inline ? btn : <div className="mb-2 flex h-8 items-center print:hidden" data-testid="back-bar">{btn}</div>;
}
